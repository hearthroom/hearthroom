import { purgeRetainedSnapshots } from '../src/review';
import { SELF, env } from 'cloudflare:test';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { legacyPolicyFixture } from './work-policy-fixture';
import { workPolicyGateway,enrollWorkAccess } from '../src/work-policy';
import {pushLine} from '../src/community/push';
import {opsMetrics} from '../src/ops-metrics';
import {HttpError} from '../src/types';
import {reconcileWorkAccess} from '../src/work-reconcile';
import { bearer, identities, makeReviewer, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite, ratingBody } from './helpers';

beforeEach(async () => {
  await resetDb(); legacyPolicyFixture();
  identities({author:10001, reviewer:20001, other:20002});
  rolesOnMainSite({roleId:'role-1', authorNumId:10001});
  reviewUpstream(); reviewOn();
  await makeReviewer(20001); await makeReviewer(20002);
});
afterEach(() => {restoreUpstream(); reviewOff();});

async function approved(intent:Record<string,unknown>={}) {
  const result = await SELF.fetch('https://c.test/v1/cards', {method:'POST', headers:{...bearer('author'),'Content-Type':'application/json'},body:JSON.stringify({roleId:'role-1',...ratingBody(false),operationId:crypto.randomUUID(),...intent})});
  expect([200,201]).toContain(result.status);
  const s=await env.DB.prepare('SELECT id FROM review_submissions ORDER BY rowid DESC LIMIT 1').first<{id:string}>();
  const claim=await SELF.fetch(`https://c.test/v1/review/${s!.id}/claim`, {method:'POST',headers:bearer('reviewer')});
  const {generation}=await claim.json() as {generation:string};
  const stamp=await SELF.fetch(`https://c.test/v1/review/${s!.id}/stamp`, {method:'POST',headers:{...bearer('reviewer'),'Content-Type':'application/json'},body:JSON.stringify({verdict:'approve',note:'original approval',generation})});
  expect(stamp.status).toBe(200);
  return s!.id;
}

it('lists only my decisions with the reviewed version and preserves blind review',async()=>{
  const id=await approved();
  const response=await SELF.fetch('https://c.test/v1/review/decisions',{headers:bearer('reviewer')});
  expect(response.status).toBe(200);
  const body=await response.json() as any;
  expect(body.items).toHaveLength(1);
  expect(body.items[0]).toMatchObject({id,verdict:'approve',status:'approved',canCorrect:true,note:'original approval'});
  expect(body.items[0].versionId).toBeTruthy();
  expect(JSON.stringify(body)).not.toMatch(/authorNumId|member_id|external_id/);
  const other=await SELF.fetch('https://c.test/v1/review/decisions',{headers:bearer('other')});
  expect((await other.json() as any).items).toEqual([]);
  expect((await SELF.fetch('https://c.test/v1/review/decisions',{headers:bearer('author')})).status).toBe(403);
});

const correct=(id:string,token='reviewer',operationId=crypto.randomUUID(),note='insufficient setting')=>SELF.fetch(`https://c.test/v1/review/${id}/correction`,{method:'POST',headers:{...bearer(token),'Content-Type':'application/json'},body:JSON.stringify({operationId,note})});

it('corrects a final approval, retains the stamp, notifies the author, and replays without a second effect',async()=>{
 const id=await approved(),operationId=crypto.randomUUID();
 await env.DB.prepare("INSERT INTO community_preferences(member_id,notifications) SELECT o.member_id,0 FROM community_card_owners o JOIN review_submissions r ON r.card_id=o.card_id WHERE r.id=? AND o.member_id IS NOT NULL ON CONFLICT(member_id) DO UPDATE SET notifications=0").bind(id).run();
 const response=await correct(id,'reviewer',operationId);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({status:'rejected',publicVersionId:null,publicState:'unpublished',operationId});
 expect(await env.DB.prepare('SELECT status,note FROM review_submissions WHERE id=?').bind(id).first()).toMatchObject({status:'rejected',note:'insufficient setting'});
 expect(await env.DB.prepare('SELECT verdict,note FROM review_stamps WHERE submission_id=?').bind(id).first()).toEqual({verdict:'approve',note:'original approval'});
 expect(await env.DB.prepare('SELECT status,approved_version_id FROM cards').first()).toEqual({status:'rejected',approved_version_id:null});
 const notices=await env.DB.prepare("SELECT extra,delivered,push_at FROM community_notifications WHERE event_key=?").bind('review-correction:'+operationId).all<{extra:string;delivered:number;push_at:number}>();
 expect(notices.results).toHaveLength(1);
 expect(notices.results[0]).toMatchObject({delivered:1,push_at:expect.any(Number)});
 expect(JSON.parse(notices.results[0].extra)).toMatchObject({correction:true,status:'rejected',note:'insufficient setting'});
 const owner=await SELF.fetch(`https://c.test/v1/mine/reviews/${id}`,{headers:bearer('author')});
 expect(owner.status).toBe(200);
 expect(await owner.json()).toMatchObject({status:'rejected',note:'insufficient setting',corrected:true});
 expect((await SELF.fetch(`https://c.test/v1/mine/reviews/${id}`,{headers:bearer('other')})).status).toBe(404);
 expect((await correct(id,'reviewer',operationId)).status).toBe(200);
 expect((await correct(id,'reviewer',operationId,'different reason')).status).toBe(409);
 expect((await env.DB.prepare('SELECT count(*) n FROM review_corrections').first<{n:number}>())!.n).toBe(1);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_review_corrections_total{operation="correct",outcome="success"} 1');
});

it('does not tell an author that public metadata changed while an update is under review',async()=>{
 await approved();
 const edit=await SELF.fetch('https://c.test/v1/cards/role-1/edit',{method:'POST',headers:bearer('author')});
 expect(edit.status).toBe(200);
 rolesOnMainSite({roleId:'role-1',authorNumId:10001,name:'Pending update'});
 const submit=await SELF.fetch('https://c.test/v1/cards',{method:'POST',headers:{...bearer('author'),'Content-Type':'application/json'},body:JSON.stringify({roleId:'role-1',...ratingBody(false),operationId:crypto.randomUUID()})});
 expect([200,201]).toContain(submit.status);
 const pending=await env.DB.prepare("SELECT id FROM review_submissions WHERE status='pending'").first<{id:string}>();
 expect(pending).toBeTruthy();
 const claim=await SELF.fetch(`https://c.test/v1/review/${pending!.id}/claim`,{method:'POST',headers:bearer('reviewer')});
 const {generation}=await claim.json() as {generation:string};
 const metadata=await SELF.fetch(`https://c.test/v1/review/${pending!.id}/tags`,{
   method:'POST',headers:{...bearer('reviewer'),'Content-Type':'application/json'},body:JSON.stringify({generation,tags:['懸疑'],fandom:'Synthetic fandom'}),
 });
 expect(metadata.status).toBe(200);
 expect(await env.DB.prepare("SELECT count(*) n FROM moderation_events WHERE reason='review'").first()).toEqual({n:2});
 expect(await env.DB.prepare("SELECT count(*) n FROM community_notifications WHERE kind='card_moderation'").first()).toEqual({n:0});
});

it('announces a correction explicitly rather than an ordinary rejection in push and Discord copy',()=>{
 const row={kind:'review_result',extra:JSON.stringify({status:'rejected',correction:true,note:'needs setting'}),actor_name:null,actor_handle:null,card_names:JSON.stringify({zh:'Synthetic card',en:'Synthetic card'})};
 expect(pushLine(row,'zh-Hant')).toContain('已從通過更正為駁回');
 expect(pushLine(row,'en')).toContain('corrected from approved to rejected');
});

it('enforces ownership, final status, 24h limit and manager override',async()=>{
 const id=await approved();
 expect((await correct(id,'other')).status).toBe(403);
 await env.DB.prepare('UPDATE review_submissions SET decided_at=? WHERE id=?').bind(Date.now()-86400001,id).run();
 expect((await correct(id)).status).toBe(403);
 await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id='member-20002'").run();
 expect((await correct(id,'other')).status).toBe(200);
});

it('keeps a durable fence after an unknown Provider reply and recovers the same operation',async()=>{
 const id=await approved(),operationId=crypto.randomUUID(),change=workPolicyGateway.change;
 workPolicyGateway.change=async(...args)=>{await change(...args);throw new Error('reply lost');};
 const firstAttempt=await correct(id,'reviewer',operationId);
 expect(firstAttempt.status,await firstAttempt.clone().text()).toBe(503);
 expect((await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(id).first<{status:string}>())!.status).toBe('approved');
 expect((await env.DB.prepare('SELECT sync_state FROM managed_work_access').first<{sync_state:string}>())!.sync_state).toBe('changing');
 workPolicyGateway.change=change;
 expect((await correct(id,'reviewer',operationId)).status).toBe(200);
});

it('can finalize a confirmed correction after a later source edit advanced Provider epoch',async()=>{
 const id=await approved(),owner=await env.DB.prepare("SELECT member_id FROM works WHERE source_role_id='role-1'").first<{member_id:string}>();
 await enrollWorkAccess(env,{memberId:owner!.member_id,roleId:'role-1',operationId:crypto.randomUUID(),access:'public',token:'author'});
 const change=workPolicyGateway.change,operationId=crypto.randomUUID();
 workPolicyGateway.change=async(env,provider,source,command,token)=>{
  const receipt=await change(env,provider,source,command,token);
  if(command.action==='correct_review'){
   await change(env,provider,source,{workId:command.workId,operationId:crypto.randomUUID(),expectedEpoch:receipt.epoch,action:'cancel'});
   throw new Error('correction committed, reply lost, source epoch advanced');
  }
  return receipt;
 };
 const attempt=await correct(id,'reviewer',operationId);expect(attempt.status,await attempt.clone().text()).toBe(503);
 workPolicyGateway.change=change;
 expect((await correct(id,'reviewer',operationId)).status).toBe(200);
});

it('restores the previous approved projection and does not announce it as a new update',async()=>{
 const first=await approved();
 const firstVersion=await env.DB.prepare('SELECT approved_version_id FROM cards').first<{approved_version_id:string}>();
 expect((await SELF.fetch('https://c.test/v1/cards/role-1/edit',{method:'POST',headers:bearer('author')})).status).toBe(200);
 rolesOnMainSite({roleId:'role-1',authorNumId:10001,name:'New name'});
 const second=await approved();expect(second).not.toBe(first);
 const followerNotices=async()=>(await env.DB.prepare("SELECT count(*) n FROM community_notifications WHERE kind='followed_work'").first<{n:number}>())!.n;
 const before=await followerNotices();
 const response=await correct(second);expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({publicState:'previous_version',publicVersionId:firstVersion!.approved_version_id});
 expect(await env.DB.prepare('SELECT status,approved_version_id,names FROM cards').first()).toMatchObject({status:'approved',approved_version_id:firstVersion!.approved_version_id});
 expect(await followerNotices()).toBe(before);
 // 定案後保留期內讀封存版（owner 2026-11-24）；保留期過了只剩公開資料，名字是那一版公開的名字
 const retained=await (await SELF.fetch(`https://c.test/v1/review/${second}/detail`,{headers:bearer('reviewer')})).json() as any;
 expect(retained.retainUntil).toBeGreaterThan(Date.now());
 await purgeRetainedSnapshots(env.DB,Date.now()+15*86_400_000);
 const historic=await SELF.fetch(`https://c.test/v1/review/${second}/detail`,{headers:bearer('reviewer')});
 expect((await historic.json() as any).detail.document.roleName).toBe('New name');
});

it('correcting an older approval preserves the newer public version',async()=>{
 const first=await approved();
 await SELF.fetch('https://c.test/v1/cards/role-1/edit',{method:'POST',headers:bearer('author')});
 const second=await approved();
 const current=await env.DB.prepare('SELECT approved_version_id FROM cards').first<{approved_version_id:string}>();
 const response=await correct(first);expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({publicState:'unchanged',publicVersionId:current!.approved_version_id});
 expect((await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(second).first<{status:string}>())!.status).toBe('approved');
});

it('keeps the database terminal guard closed without a Provider-confirmed correction',async()=>{
 const id=await approved();
 await expect(env.DB.prepare("UPDATE review_submissions SET status='rejected' WHERE id=?").bind(id).run()).rejects.toThrow('submission already decided');
});

it('releases a definitively refused stale-epoch intent so the reviewer can reload and confirm a new operation',async()=>{
 const id=await approved(),change=workPolicyGateway.change;
 workPolicyGateway.change=async(env,provider,source,command,token)=>{
  if(command.action==='correct_review'){
   await change(env,provider,source,{workId:command.workId,operationId:crypto.randomUUID(),expectedEpoch:command.expectedEpoch,action:'cancel'});
   throw new HttpError(409,'visibility_operation_conflict');
  }
  return change(env,provider,source,command,token);
 };
 expect((await correct(id)).status).toBe(409);
 expect((await env.DB.prepare('SELECT state FROM review_corrections').first<{state:string}>())!.state).toBe('conflict');
 expect((await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(id).first<{status:string}>())!.status).toBe('approved');
 expect((await env.DB.prepare('SELECT sync_state FROM managed_work_access').first<{sync_state:string}>())!.sync_state).toBe('complete');
 workPolicyGateway.change=change;
 expect((await correct(id)).status).toBe(200);
});

it('waits for an unknown reward payout to reconcile before completing correction',async()=>{
 const id=await approved(),campaign=crypto.randomUUID(),reward=crypto.randomUUID();
 const s=await env.DB.prepare('SELECT card_id FROM review_submissions WHERE id=?').bind(id).first<{card_id:string}>();
 const owner=await env.DB.prepare("SELECT member_id FROM works WHERE source_role_id='role-1'").first<{member_id:string}>();
 await env.DB.prepare(`INSERT INTO card_reward_campaigns(id,slug,title,starts_at,ends_at,weekly_limit,reward,status,created_at,updated_at) VALUES(?,'synthetic-season','{}',0,9999999999999,6,20000,'active',0,0)`).bind(campaign).run();
 await env.DB.prepare(`INSERT INTO card_rewards(id,campaign_id,work_key,card_id,member_id,recipient_account_no,amount,status,requested_by,created_at,updated_at,retention_role_id,public_days)
  VALUES(?,?,?,?,?,10001,20000,'pending','member-20001',0,0,'role-1',30)`).bind(reward,campaign,'synthetic-work',s!.card_id,owner!.member_id).run();
 expect((await correct(id)).status).toBe(503);
 expect((await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(id).first<{status:string}>())!.status).toBe('approved');
 await env.DB.prepare("UPDATE card_rewards SET status='paid',provider_entry_id=? WHERE id=?").bind(crypto.randomUUID(),reward).run();
 expect((await correct(id)).status).toBe(200);
 const command=await env.DB.prepare("SELECT command FROM review_corrections WHERE state='complete'").first<{command:string}>();
 expect(JSON.parse(command!.command).rewardPayoutEntryIds).toHaveLength(1);
 // A payout whose due-read happened before correction cannot arrive after it.
 await expect(env.DB.prepare(`INSERT INTO card_rewards(id,campaign_id,work_key,card_id,member_id,recipient_account_no,amount,status,requested_by,created_at,updated_at,retention_role_id,public_days)
  SELECT ?,campaign_id,'synthetic-delayed-work',card_id,member_id,recipient_account_no,amount,'pending',requested_by,0,0,retention_role_id,public_days FROM card_rewards WHERE id=?`).bind(crypto.randomUUID(),reward).run()).rejects.toThrow('review correction');
});

it('does not let an unadmitted correction preempt a moderation fence during reconciliation',async()=>{
 const id=await approved();
 const owner=await env.DB.prepare("SELECT member_id FROM works WHERE source_role_id='role-1'").first<{member_id:string}>();
 await enrollWorkAccess(env,{memberId:owner!.member_id,roleId:'role-1',operationId:crypto.randomUUID(),access:'public',token:'author'});
 await env.DB.prepare("INSERT OR IGNORE INTO moderation_state(provider,source_role_id) VALUES('arkolink','role-1')").run();
 await env.DB.prepare("UPDATE moderation_state SET public_blocked=1 WHERE source_role_id='role-1'").run();
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id='moderation-owner' WHERE source_role_id='role-1'").run();
 expect((await correct(id)).status).toBe(409);
 expect((await env.DB.prepare('SELECT state FROM review_corrections').first<{state:string}>())!.state).toBe('conflict');
 const result=await reconcileWorkAccess(env);
 expect(result.complete).toBe(1);
 expect((await env.DB.prepare('SELECT restriction,confirmed_moderation_revision,moderation_revision FROM managed_work_access').first())).toEqual({restriction:'suspended',confirmed_moderation_revision:1,moderation_revision:1});
 await env.DB.prepare("UPDATE moderation_state SET public_blocked=0 WHERE source_role_id='role-1'").run();
 await reconcileWorkAccess(env);
 await env.DB.prepare("INSERT INTO member_follows(member_id,author_id,created_at) VALUES('member-20002',?,?)").bind(owner!.member_id,Date.now()).run();
 await SELF.fetch('https://c.test/v1/cards/role-1/edit',{method:'POST',headers:bearer('author')});
 const next=await approved({updateKind:'major',updateNote:'Synthetic new chapter'});
 expect(await env.DB.prepare('SELECT e.state FROM card_update_events e JOIN hosting_versions v ON v.version_id=e.version_id WHERE v.submission_id=?').bind(next).first()).toEqual({state:'published'});
 expect((await env.DB.prepare("SELECT count(*) n FROM community_notifications WHERE kind='followed_work'").first<{n:number}>())!.n).toBe(1);
});

it('never restores a previous approved revision that is still blocked by moderation',async()=>{
 const first=await approved();
 const firstVersion=await env.DB.prepare('SELECT approved_version_id FROM cards').first<{approved_version_id:string}>();
 await SELF.fetch('https://c.test/v1/cards/role-1/edit',{method:'POST',headers:bearer('author')});
 const second=await approved();expect(second).not.toBe(first);
 await env.DB.prepare(`INSERT INTO moderation_cases(id,provider,source_role_id,version_id,title,author_member_id,card_number,public_evidence,action,reason,created_by,operation_id,status,created_at)
  VALUES('synthetic-case','arkolink','role-1',?,'synthetic','synthetic',100001,'{}','suspend','synthetic','synthetic','synthetic-case-op','dismissed',0)`).bind(firstVersion!.approved_version_id).run();
 // The suspension blocked both revisions; a later restore cleared only B.
 await env.DB.prepare('DELETE FROM moderation_blocked_versions WHERE version_id=(SELECT version_id FROM hosting_versions WHERE submission_id=?)').bind(second).run();
 const response=await correct(second);expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({publicState:'unpublished',publicVersionId:null});
});

it('does not restore an approval from before the last moderation floor',async()=>{
 await approved();
 expect((await SELF.fetch('https://c.test/v1/cards/role-1/edit',{method:'POST',headers:bearer('author')})).status).toBe(200);
 rolesOnMainSite({roleId:'role-1',authorNumId:10001,name:'Approved after moderation'});
 const second=await approved();
 const owner=await env.DB.prepare("SELECT member_id FROM works WHERE source_role_id='role-1'").first<string>('member_id');
 await enrollWorkAccess(env,{memberId:owner!,roleId:'role-1',operationId:crypto.randomUUID(),access:'public',token:'author'});
 expect((await env.DB.prepare("UPDATE managed_work_access SET review_epoch_floor=1").run()).meta.changes).toBe(1);
 const response=await correct(second);
 expect(response.status,await response.clone().text()).toBe(200);
 expect(await response.json()).toMatchObject({publicState:'unpublished'});
});

it('blocks the hosted authorization while a moderation receipt is pending',async()=>{
 const id=await approved();
 const {hostingDecision}=await import('../src/hosting');
 const v=await env.DB.prepare("SELECT version_id,card_id,member_id,work_id FROM hosting_versions WHERE submission_id=?").bind(id).first<{version_id:string;card_id:string;member_id:string;work_id:string}>();
 await enrollWorkAccess(env,{memberId:v!.member_id,roleId:'role-1',operationId:crypto.randomUUID(),access:'public',token:'author'});
 expect((await hostingDecision(env.DB,v!.version_id)).status).toBe('approved');
 const key=crypto.randomUUID();
 await env.DB.prepare(`INSERT INTO moderation_operations(operation_id,provider,source_role_id,work_id,card_id,action,state,intent_hash,created_at,updated_at)
  VALUES(?,'arkolink','role-1',?,?,'make_private','applying','fixture',1,1)`).bind(key,v!.work_id,v!.card_id).run();
 await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing',sync_operation_id=? WHERE work_id=?").bind(key,v!.work_id).run();
 expect((await hostingDecision(env.DB,v!.version_id)).status).toBe('revoked');
});
