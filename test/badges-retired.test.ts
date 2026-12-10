import {env} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {badgeCollection,sweepMilestones} from '../src/community/badges';
import {badgeReward} from '../shared/badge-rarity';
import {RETIRED_BADGES,badgeShelf} from '../shared/community-badges';
import {applyBadgeStats} from '../src/badge-stats';
import {snapshotCache} from '../src/snapshot-cache';

// 下架（owner 2026-12-01）：關注作者、收藏卡片兩組零成本、沒有上限，停止發放；已拿到的保留、不收回，沒領的積分歸零。
// 2026-12-02 再下架修訂表以外的一般舊成就：慧眼系列、評分、新手（初次見面、存檔點、自我介紹）、老朋友、精選作者、邀請階梯、開站與內測元老。
const RETIRED=['player_follows_5','player_follows_20','player_follows_50','player_favorites_10','player_favorites_50','player_favorites_100',
 'player_scout_1','player_scout_5','player_scout_20','player_rater_10','player_rater_50','player_first_play','player_saver','member_profile',
 'member_anniversary','creator_featured','invite_3','invite_10','invite_30','invite_100','invite_paid_10','opening_veteran','beta_veteran'];
let member:string,author:string;
beforeEach(async()=>{await resetDb();member=await makeMember(11);author=await makeMember(22);});
afterEach(restoreUpstream);
const awarded=async()=>(await env.DB.prepare('SELECT badge FROM community_awards WHERE member_id=? ORDER BY badge').bind(member).all<{badge:string}>()).results.map(r=>r.badge);

it('stops awarding the follow and favorite ladders and hides them until earned',async()=>{
 expect([...RETIRED_BADGES].sort()).toEqual([...RETIRED].sort());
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

// 聖誕徽章：XMAS2026 關著（含預覽，徽章牆不分預覽身分）時，還沒拿到的聖誕徽章不上牆、不算進總數；拿到的照列。
it('hides locked Christmas badges unless XMAS2026 is on, keeping owned ones',async()=>{
 const settings=env as unknown as {XMAS2026?:string};const saved=settings.XMAS2026;
 const xmas=async()=>(await badgeCollection(env,member)).items.filter(b=>b.key.startsWith('event_xmas_2026_')).map(b=>[b.key,b.state]);
 for(const sql of env.TEST_MIGRATIONS.find(m=>m.name.includes('_xmas2026_badges'))!.queries)await env.DB.prepare(sql).run();
 snapshotCache.namespace=`badges-retired-xmas-${Date.now()}`;
 try{
  for(const mode of [undefined,'off','preview']){settings.XMAS2026=mode;expect(await xmas()).toEqual([]);}
  settings.XMAS2026='on';expect((await xmas()).length).toBe(6);
  await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,'event_xmas_2026_pick','xmas_pick',1)").bind(member).run();
  settings.XMAS2026='off';expect(await xmas()).toEqual([['event_xmas_2026_pick','earned']]);
 }finally{settings.XMAS2026=saved;}
});
