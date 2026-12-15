import {createExecutionContext,env,waitOnExecutionContext} from 'cloudflare:test';
import {afterEach,beforeEach,expect,it} from 'vitest';
import worker from '../src/index';
import {startsAtPrimary} from '../src/d1-session';
import {upsertCard} from '../src/cards';
import {bearer,identities,makeAgent,makeMember,makeReviewer,resetDb,restoreUpstream,role} from './helpers';

let card:string;
const db=env.DB;
beforeEach(async()=>{
  await resetDb();
  await makeMember(10001);
  await makeReviewer(2);
  await makeAgent(3);
  identities({author:10001,reviewer:2,agent:3});
  card=(await upsertCard(db,role({roleId:'reviewed',name:'Synthetic card',authorNumId:10001}),Date.now())).id;
});
afterEach(restoreUpstream);

it('exposes the opt-in only to human reviewers and starts sensitive reads at primary',async()=>{
  for(const [token,flag,status] of [['reviewer','false',200],['reviewer','true',200],['author','true',403],['agent','true',403]] as const){
    const ctx=createExecutionContext();
    const bindings={...env,MODERATION_V2_ENABLED:flag};
    const r=await worker.fetch(new Request('https://c.test/v1/moderation/capabilities',{headers:bearer(token)}),bindings,ctx);
    await waitOnExecutionContext(ctx);
    expect(r.status).toBe(status);
    if(status===200){
      expect(r.headers.get('Cache-Control')).toContain('no-store');
      expect(await r.json()).toEqual({moderationV2:flag==='true'});
    }
  }
  for(const url of ['moderation/capabilities','moderation/proposals','moderation/proposals/x/detail','moderation/card-reports/x/reports/y/detail','moderation/cards/1/detail','review/me','me/header-summary']){
    expect(startsAtPrimary('GET','/v1/'+url),url).toBe(true);
  }
});

it('serializes open proposals per work even while applying, then allows a new proposal',async()=>{
  const submit=(id:string)=>db.prepare(`INSERT INTO moderation_proposals
   (id,provider,source_role_id,card_id,author_member_id,version_id,expected_epoch,action,reason,created_by,operation_id,created_at)
   VALUES(?1,'arkolink','reviewed',?2,'member-10001','v',1,'delete','internal','member-2',?1,10)`).bind(id,card).run();
  await submit('first');
  await expect(submit('second')).rejects.toThrow(/UNIQUE/);
  await db.prepare("UPDATE moderation_proposals SET status='applying' WHERE id='first'").run();
  await expect(submit('second')).rejects.toThrow(/UNIQUE/);
  await db.prepare("UPDATE moderation_proposals SET status='applied' WHERE id='first'").run();
  await submit('second');
  expect(await db.prepare("SELECT public_blocked FROM cards WHERE id=?").bind(card).first('public_blocked')).toBe(0);
});

it.each([false,true])('only bypasses dismissal effects for a recorded conversion (migration=%s)',async(migrating)=>{
  await db.prepare("INSERT INTO moderation_state(provider,source_role_id) VALUES('arkolink','reviewed')").run();
  await db.prepare(`INSERT INTO moderation_cases
    (id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
    SELECT 'case','arkolink','reviewed','v','Synthetic','member-10001','suspend','reason','member-2','op',1,id,rating,'{}' FROM cards WHERE id=?`).bind(card).run();
  await db.prepare("INSERT INTO moderation_blocked_versions(version_id,case_id) VALUES('v','case')").run();
  const reason='moderation.resolution.migrated_private';
  if(migrating){
    await db.prepare("UPDATE moderation_cases SET status='dismissed',resolution=?,migration_operation_id='migration-op' WHERE id='case'").bind(reason).run();
  }else{
    await db.prepare("UPDATE moderation_cases SET status='disputed' WHERE id='case'").run();
    await db.prepare("UPDATE moderation_cases SET status='dismissed',resolution=? WHERE id='case'").bind(reason).run();
  }
  expect(await db.prepare('SELECT public_blocked FROM cards WHERE id=?').bind(card).first('public_blocked')).toBe(migrating?1:0);
  expect(await db.prepare("SELECT count(*) n FROM moderation_blocked_versions WHERE case_id='case'").first('n')).toBe(migrating?1:0);
  expect(await db.prepare("SELECT count(*) n FROM card_moderation_receipts WHERE action='restore_public'").first('n')).toBe(migrating?0:1);
});

it('keeps deletion audit without leaking the internal note or generating a suspend notice',async()=>{
  await db.prepare(`INSERT INTO reviewer_card_deletions
    (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at,proposal_id,author_note)
    VALUES('rm',?,'arkolink','reviewed','member-2','internal',0,'hiding',1,'proposal','public note')`).bind(card).run();
  await db.prepare("UPDATE reviewer_card_deletions SET state='hidden',hidden_at=2,expires_at=2592000002 WHERE removal_id='rm'").run();
  expect(await db.prepare("SELECT count(*) n FROM audit_log WHERE action='reviewer_card_delete'").first('n')).toBe(1);
  expect(await db.prepare('SELECT count(*) n FROM card_moderation_receipts').first('n')).toBe(0);
  await db.prepare(`INSERT INTO card_moderation_receipts(event_key,card_id,action,reason,created_at)
    VALUES('reviewer-card-deletion:rm',?,'deleted','public note',2)`).bind(card).run();
  const row=await db.prepare("SELECT path,extra FROM community_notifications WHERE event_key='reviewer-card-deletion:rm'").first<{extra:string;path:string}>();
  expect(row?.path).toBe('/me/notifications');
  expect(JSON.parse(row!.extra)).toMatchObject({action:'deleted',restoreUntil:2592000002,reason:'public note'});
  expect(row!.extra).not.toContain('internal');
});
