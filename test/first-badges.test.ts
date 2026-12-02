import {env} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {applyBadgeStats,type BadgeStats} from '../src/badge-stats';
import {awardFirstBadges,STAT_FIRST_BADGES} from '../src/community/first-badges';
import {badgeCollection,sweepMilestones} from '../src/community/badges';
import {badgeRarity,badgeReward} from '../shared/badge-rarity';

const DAY=86400000,base=Date.parse('2027-03-01T00:00:00Z');
const members:string[]=[];
beforeEach(async()=>{await resetDb();members.length=0;for(let i=1;i<=12;i++)members.push(await makeMember(100+i));});
afterEach(restoreUpstream);
const stats=(n:number,extra:Partial<BadgeStats>):BadgeStats=>({accountNo:100+n,effectiveInvites:0,netTopupUsdMicros:0,consumedCredits:0,complete:true,...extra});
const lighthouse=(n:number,at:number)=>applyBadgeStats(env,members[n-1],stats(n,{paidInvites:100,paidInvites100At:new Date(at).toISOString()}),base);
const holders=async(badge:string)=>(await env.DB.prepare('SELECT member_id,created_at FROM community_awards WHERE badge=? ORDER BY created_at').bind(badge).all<{member_id:string;created_at:number}>()).results;

it('rates and pays the one-of-a-kind badges as designed',()=>{
 expect(badgeRarity({key:'sole_lighthouse',category:'invite'})).toBe('unique');
 expect(badgeRarity({key:'sole_lighthouse_pioneer',category:'invite'})).toBe('epic');
 expect(badgeReward({key:'sole_lighthouse',category:'invite'})).toBe(100000);
 expect(badgeReward({key:'sole_starlight',category:'spend'})).toBe(0);
 expect(badgeReward({key:'sole_starlight_pioneer',category:'spend'})).toBe(0);
 // 修訂表以外的一般舊成就已停止發放（2026-12-02）
 expect(badgeReward({key:'invite_paid_10',category:'invite'})).toBe(0);
});

it('no longer awards the retired paid-friends milestone, though Harbor still counts paid invites',async()=>{
 await applyBadgeStats(env,members[0],stats(1,{paidInvites:10}),base);
 await sweepMilestones(env);
 // 修訂表以外的一般舊成就已停止發放（2026-12-02）
 expect((await badgeCollection(env,members[0])).items.find(b=>b.key==='invite_paid_10')).toBeUndefined();
 expect(await env.DB.prepare('SELECT paid_invites FROM badge_qualifications WHERE member_id=?').bind(members[0]).first('paid_invites')).toBe(10);
});

it('crowns whoever crossed first, not whoever was read first, once the hold has passed',async()=>{
 await lighthouse(2,base-5*DAY);             // 先讀到，越線較晚
 await lighthouse(3,base-2*DAY);             // 還在 7 天確認期內
 await awardFirstBadges(env,STAT_FIRST_BADGES,base);
 expect(await holders('sole_lighthouse')).toEqual([]);   // 確認期沒過，誰都不發
 await lighthouse(1,base-6*DAY);             // 晚讀到，越線較早
 await awardFirstBadges(env,STAT_FIRST_BADGES,base+2*DAY);
 expect((await holders('sole_lighthouse')).map(r=>r.member_id)).toEqual([members[0]]);
 expect((await holders('sole_lighthouse')).map(r=>r.created_at)).toEqual([base-6*DAY]);
 expect((await holders('sole_lighthouse_pioneer')).map(r=>r.member_id)).toEqual([members[1]]);
 await awardFirstBadges(env,STAT_FIRST_BADGES,base+6*DAY);
 expect((await holders('sole_lighthouse_pioneer')).map(r=>r.member_id)).toEqual([members[1],members[2]]);
 expect((await badgeCollection(env,members[2])).items.find(b=>b.key==='sole_lighthouse_pioneer')).toMatchObject({state:'earned'});
});

it('keeps a revoked crown empty and stops at nine pioneers',async()=>{
 for(let i=1;i<=12;i++)await lighthouse(i,base-30*DAY+i*1000);
 await awardFirstBadges(env,STAT_FIRST_BADGES,base);
 expect((await holders('sole_lighthouse')).map(r=>r.member_id)).toEqual([members[0]]);
 expect(await holders('sole_lighthouse_pioneer')).toHaveLength(9);
 await env.DB.prepare("UPDATE community_awards SET revoked_at=? WHERE badge='sole_lighthouse'").bind(base).run();
 await awardFirstBadges(env,STAT_FIRST_BADGES,base+DAY);
 expect((await holders('sole_lighthouse')).map(r=>r.member_id)).toEqual([members[0]]);
 expect(await env.DB.prepare("INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at) VALUES(?,'sole_lighthouse','x',1)").bind(members[5]).run().then(r=>r.meta.changes)).toBe(0);
});

it('confirms the spending crown only after 30 days and only while both totals still qualify',async()=>{
 const crossed=base-20*DAY;
 await applyBadgeStats(env,members[0],stats(1,{netTopupUsdMicros:1_000_000_000,consumedCredits:6_000_000,starlightAt:new Date(crossed).toISOString()}),base);
 await awardFirstBadges(env,STAT_FIRST_BADGES,base);
 expect(await holders('sole_starlight')).toEqual([]);
 // 退款後淨儲值掉到門檻下：確認期到了也不發
 await applyBadgeStats(env,members[0],stats(1,{netTopupUsdMicros:900_000_000,consumedCredits:6_000_000,starlightAt:null}),base+1);
 await awardFirstBadges(env,STAT_FIRST_BADGES,crossed+31*DAY);
 expect(await holders('sole_starlight')).toEqual([]);
 await applyBadgeStats(env,members[0],stats(1,{netTopupUsdMicros:1_200_000_000,consumedCredits:6_500_000,starlightAt:new Date(crossed+DAY).toISOString()}),base+2);
 await awardFirstBadges(env,STAT_FIRST_BADGES,crossed+31*DAY);
 expect((await holders('sole_starlight')).map(r=>r.member_id)).toEqual([members[0]]);
});

it('leaves older Harbor responses without the new fields untouched',async()=>{
 await applyBadgeStats(env,members[0],stats(1,{paidInvites:120,paidInvites100At:new Date(base-20*DAY).toISOString()}),base);
 await applyBadgeStats(env,members[0],stats(1,{}),base+1);
 expect(await env.DB.prepare('SELECT paid_invites,paid_invites_100_at FROM badge_qualifications WHERE member_id=?').bind(members[0]).first()).toEqual({paid_invites:120,paid_invites_100_at:base-20*DAY});
});

it('awards the 500-character badge by verified crossing time after the full refresh round',async()=>{
 const wander=(n:number,count:number,at:number|null)=>applyBadgeStats(env,members[n-1],stats(n,{exploredRoles:count,exploredRoles500At:at===null?null:new Date(at).toISOString()}),base);
 await wander(1,499,null);
 await wander(2,500,base-2*DAY);
 await wander(3,520,base-3*DAY);
 // 全站刷完一輪後放行（2026-11-25）：照越線時間排，最早的拿唯一，下一位拿先驅；沒滿 500 的不算。
 await awardFirstBadges(env,STAT_FIRST_BADGES,base+10*DAY);
 expect(await holders('sole_wanderer')).toEqual([{member_id:members[2],created_at:base-3*DAY}]);
 expect(await holders('sole_wanderer_pioneer')).toEqual([{member_id:members[1],created_at:base-2*DAY}]);
 expect(await env.DB.prepare('SELECT explored_roles,explored_roles_500_at FROM badge_qualifications WHERE member_id=?').bind(members[2]).first()).toEqual({explored_roles:520,explored_roles_500_at:base-3*DAY});
 // 舊版 Harbor 沒有這兩個欄位：不動已存的數，徽章牆照舊顯示進度。
 await applyBadgeStats(env,members[0],stats(1,{}),base+1);
 await sweepMilestones(env);
 expect((await badgeCollection(env,members[0])).items.find(b=>b.key==='player_explorer_300')).toMatchObject({state:'earned',progress:{value:499,target:300}});
});

it('seeks paid crossings by time and member while preserving the actual award candidates',async()=>{
 await env.DB.batch([
  env.DB.prepare(`WITH RECURSIVE n(x) AS(VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<12000)
   INSERT INTO members(id,handle,created_at,account_class) SELECT 'badge-fixture-'||x,'badge-fixture-'||x,1,'normal' FROM n`),
  env.DB.prepare(`INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at)
   SELECT id,1,0,0,0,1 FROM members WHERE id LIKE 'badge-fixture-%'`),
  env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(members[0]),
  env.DB.prepare("INSERT INTO legacy_account_fence(public_no,member_id,handle,request_id,created_at) VALUES(279,?,'retired','fixture',1)").bind(members[1]),
 ]);
 for(let i=1;i<=4;i++)await lighthouse(i,base-9*DAY);
 await lighthouse(5,base-7*DAY);
 await lighthouse(6,base-7*DAY+1);
 await applyBadgeStats(env,members[6],stats(7,{paidInvites:99,paidInvites100At:new Date(base-9*DAY).toISOString()}),base);
 await applyBadgeStats(env,members[7],stats(8,{paidInvites:100}),base);

 const badge=STAT_FIRST_BADGES.find(b=>b.key==='sole_lighthouse')!;
 let query='',values:unknown[]=[],reads=0;
 let candidates:unknown[]=[];
 const db={prepare(sql:string){
  const stmt=env.DB.prepare(sql);
  if(!sql.includes('paid_invites_100_at AS at'))return stmt;
  query=sql;
  return {bind(...binds:unknown[]){
   values=binds;
   return {async all(){
    const result=await stmt.bind(...binds).all();
    reads=result.meta.rows_read;
    candidates=result.results;
    return result;
   }};
  }};
 }} as unknown as D1Database;
 await awardFirstBadges({...env,DB:db},[badge],base);

 const previous=await env.DB.prepare(query.replace('FROM badge_qualifications','FROM badge_qualifications INDEXED BY sqlite_autoindex_badge_qualifications_1')).bind(...values).all();
 expect(candidates).toEqual(previous.results);
 const tied=[members[2],members[3]].sort();
 expect(await holders('sole_lighthouse')).toEqual([{member_id:tied[0],created_at:base-9*DAY}]);
 expect(await holders('sole_lighthouse_pioneer')).toEqual([{member_id:tied[1],created_at:base-9*DAY},{member_id:members[4],created_at:base-7*DAY}]);
 const plan=(await env.DB.prepare('EXPLAIN QUERY PLAN '+query).bind(...values).all<{detail:string}>()).results.map(r=>r.detail).join('\n');
 console.log('D1 paid-invite rows_read',previous.meta.rows_read,reads,'\n'+plan);
 expect(plan).toContain('badge_qualifications_paid_invites_100');
 expect(plan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/);
 expect(reads).toBeLessThan(100);
});
