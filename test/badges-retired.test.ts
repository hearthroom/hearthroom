import {env} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {badgeCollection,sweepMilestones} from '../src/community/badges';
import {badgeReward} from '../shared/badge-rarity';
import {RETIRED_BADGES,badgeShelf} from '../shared/community-badges';
import {applyBadgeStats,badgeStatsMaintenance} from '../src/badge-stats';
import {communityMaintenance} from '../src/community/service';
import {STAT_FIRST_BADGES,LOCAL_FIRST_BADGES} from '../src/community/first-badges';
import {snapshotCache} from '../src/snapshot-cache';

// 下架（owner 2026-12-01）：關注作者、收藏卡片兩組零成本、沒有上限，停止發放；已拿到的保留、不收回，沒領的積分歸零。
// 2026-12-02 再下架修訂表以外的一般舊成就：慧眼系列、評分、新手（初次見面、存檔點、自我介紹）、老朋友、精選作者、邀請階梯、開站與內測元老。
const RETIRED=['player_follows_5','player_follows_20','player_follows_50','player_favorites_10','player_favorites_50','player_favorites_100',
 'player_scout_1','player_scout_5','player_scout_20','player_rater_10','player_rater_50','player_first_play','player_saver','member_profile',
 'member_anniversary','creator_featured','invite_3','invite_10','invite_30','invite_100','invite_paid_10','opening_veteran','beta_veteran'];
// 2026-12-14 全服唯一與先驅版也下架：不再發、沒拿到的不顯示；拿到的保留，沒領的積分照舊可領。
const SOLE=['lighthouse','wanderer','starlight','treasured','beloved','eloquent','founder','triple_crown','double_crown','grand_slam'].flatMap(n=>[`sole_${n}`,`sole_${n}_pioneer`]);
let member:string,author:string;
beforeEach(async()=>{await resetDb();member=await makeMember(11);author=await makeMember(22);});
afterEach(restoreUpstream);
const awarded=async()=>(await env.DB.prepare('SELECT badge FROM community_awards WHERE member_id=? ORDER BY badge').bind(member).all<{badge:string}>()).results.map(r=>r.badge);

it('stops awarding the follow and favorite ladders and hides them until earned',async()=>{
 expect([...RETIRED_BADGES].sort()).toEqual([...RETIRED,...SOLE].sort());
 for(let i=0;i<60;i++){const who=await makeMember(1000+i);await env.DB.prepare('INSERT INTO member_follows VALUES (?,?,1)').bind(member,who).run();}
 for(let i=0;i<12;i++){
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES (?,?,22,'{}','{}',1,1,'approved','arkolink')").bind(200000+i,'role-'+i).run();
  await env.DB.prepare('INSERT INTO member_favorites VALUES (?,?,1)').bind(member,200000+i).run();
 }
 await sweepMilestones(env);
 const wall=await badgeCollection(env,member);
 for(const key of RETIRED){
  expect(await awarded()).not.toContain(key);
  expect(wall.items.find(b=>b.key===key)).toBeUndefined();
 }
});

it('keeps an earned retired badge, marks it and pays nothing more',async()=>{
 await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES (?,'player_follows_5','metric-v1',1)").bind(member).run();
 const item=(await badgeCollection(env,member)).items.find(b=>b.key==='player_follows_5');
 expect(item).toMatchObject({state:'earned',retired:true});
 expect(item).not.toHaveProperty('reward');
 for(const key of RETIRED)expect(badgeReward({key,category:key.startsWith('player_follows')?'social':'play'})).toBe(0);
 await env.DB.prepare('INSERT INTO community_preferences(member_id,public_badges) VALUES (?,1)').bind(member).run();
 expect((await badgeCollection(env,member,true)).items.map(b=>b.key)).toContain('player_follows_5');
 expect(author).toBeTruthy();
});

it('no longer awards the general old badges anywhere and puts held ones on the retired shelf',async()=>{
 // 條件都滿足：聊過一張卡、存過檔、改過自介、早期註冊、評過分
 await env.DB.prepare('UPDATE members SET created_at=1,profile_edited_at=1 WHERE id=?').bind(member).run();
 await env.DB.prepare("INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at) VALUES (?,'arkolink','r1','c1',1,1)").bind(member).run();
 for(let i=0;i<12;i++)await env.DB.prepare('INSERT INTO card_scores(card_id,member_id,score,created_at,updated_at) VALUES (?,?,5,1,1)').bind(String(300000+i),member).run();
 await sweepMilestones(env);
 const wall=await badgeCollection(env,member);
 for(const key of ['player_first_play','member_profile','opening_veteran','beta_veteran','player_rater_10']){
  expect(await awarded()).not.toContain(key);
  expect(wall.items.find(b=>b.key===key)).toBeUndefined();
 }
 expect(badgeShelf({key:'opening_veteran',category:'member'})).toEqual({volume:'community',series:'retired'});
 expect(badgeShelf({key:'invite_30',category:'invite'})).toEqual({volume:'community',series:'retired'});
});

it('stops the invite ladder in the stats refresh without taking back the ones already earned',async()=>{
 const stats={accountNo:11,effectiveInvites:120,netTopupUsdMicros:0,consumedCredits:0,complete:true};
 await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES (?,'invite_3','badge-stats-v1',1)").bind(member).run();
 await applyBadgeStats(env,member,stats);
 expect(await awarded()).toEqual(['invite_3']);                       // 120 人也不再發 10/30/100
 await applyBadgeStats(env,member,{...stats,effectiveInvites:0});
 const held=(await badgeCollection(env,member)).items.find(b=>b.key==='invite_3');
 expect(held).toMatchObject({state:'earned',retired:true});            // 人數掉下來也不收回
 expect(held).not.toHaveProperty('reward');
});

it('retires the one-of-a-kind badges: no new award, hidden unless held, holders keep badge and credits',async()=>{
 expect([...STAT_FIRST_BADGES,...LOCAL_FIRST_BADGES].map(b=>b.key).sort()).toEqual(SOLE.filter(k=>!k.endsWith('_pioneer')).sort());
 // 已越線、確認期也過了：以前會拿到燈塔守護者
 await env.DB.prepare('INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at,paid_invites,paid_invites_100_at) VALUES (?,11,0,0,0,1,120,1)').bind(member).run();
 // 已有 100 個讚滿一天的留言：以前會拿到妙語連珠
 await env.DB.prepare("INSERT INTO comments(id,card_id,member_id,content,created_at) VALUES('c1',100001,?,'hi',1)").bind(member).run();
 for(let i=0;i<100;i++)await env.DB.prepare("INSERT INTO comment_likes(comment_id,member_id,created_at) VALUES('c1',?,1)").bind(await makeMember(3000+i)).run();
 await badgeStatsMaintenance(env);await communityMaintenance(env);   // 兩條排程路徑都不再發
 expect((await awarded()).filter(k=>k.startsWith('sole_'))).toEqual([]);
 await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES (?,'sole_founder','sole-v1',1)").bind(author).run();
 const wall=await badgeCollection(env,member);
 expect(wall.items.filter(b=>b.key.startsWith('sole_'))).toEqual([]);  // 別人拿走的也不再列「已被拿走」
 const held=(await badgeCollection(env,author)).items.filter(b=>b.key.startsWith('sole_'));
 expect(held.map(b=>b.key)).toEqual(['sole_founder']);
 expect(held[0]).toMatchObject({state:'earned',retired:true,reward:30000});
 expect(badgeShelf({key:'sole_founder',category:'creation'})).toEqual({volume:'community',series:'retired'});
});

// 聖誕徽章：XMAS2026 關著（含預覽，徽章牆不分預覽身分）時，還沒拿到的聖誕徽章不上牆、不算進總數；拿到的照列。
it('hides locked Christmas badges unless XMAS2026 is on, keeping owned ones',async()=>{
 const settings=env as unknown as {XMAS2026?:string};const saved=settings.XMAS2026;
 const xmas=async()=>(await badgeCollection(env,member)).items.filter(b=>b.key.startsWith('event_xmas_2026_')).map(b=>[b.key,b.state]);
 for(const name of ['_xmas2026_badges','_xmas2026_badge_forms'])for(const sql of env.TEST_MIGRATIONS.find(m=>m.name.includes(name))!.queries)await env.DB.prepare(sql).run();
 snapshotCache.namespace=`badges-retired-xmas-${Date.now()}`;
 try{
  for(const mode of [undefined,'off','preview']){settings.XMAS2026=mode;expect(await xmas()).toEqual([]);}
  // 2026 聖誕季是一枚成就三種形態：沒拿到時只列第一種，拿到後只列拿到的那一種
  settings.XMAS2026='on';expect((await xmas()).sort()).toEqual([['event_xmas_2026_pick','locked'],['event_xmas_2026_t1','locked']]);
  await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,'event_xmas_2026_t2','xmas2026_pass',1)").bind(member).run();
  expect((await xmas()).sort()).toEqual([['event_xmas_2026_pick','locked'],['event_xmas_2026_t2','earned']]);
  await env.DB.prepare("DELETE FROM community_awards WHERE badge='event_xmas_2026_t2'").run();
  await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,'event_xmas_2026_pick','xmas_pick',1)").bind(member).run();
  settings.XMAS2026='off';expect(await xmas()).toEqual([['event_xmas_2026_pick','earned']]);
 }finally{settings.XMAS2026=saved;}
});
