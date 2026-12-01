import {env} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {badgeCollection,sweepMilestones} from '../src/community/badges';
import {badgeReward} from '../shared/badge-rarity';
import {RETIRED_BADGES} from '../shared/community-badges';

// 下架（owner 2026-12-01）：關注作者、收藏卡片兩組零成本、沒有上限，停止發放；已拿到的保留、不收回，沒領的積分歸零。
const RETIRED=['player_follows_5','player_follows_20','player_follows_50','player_favorites_10','player_favorites_50','player_favorites_100'];
let member:string,author:string;
beforeEach(async()=>{await resetDb();member=await makeMember(11);author=await makeMember(22);});
afterEach(restoreUpstream);
const awarded=async()=>(await env.DB.prepare('SELECT badge FROM community_awards WHERE member_id=? ORDER BY badge').bind(member).all<{badge:string}>()).results.map(r=>r.badge);

it('stops awarding the follow and favorite ladders and hides them until earned',async()=>{
 expect([...RETIRED_BADGES].sort()).toEqual([...RETIRED].sort());
 for(let i=0;i<60;i++){const who=await makeMember(1000+i);await env.DB.prepare('INSERT INTO member_follows VALUES (?,?,1)').bind(member,who).run();}
 for(let i=0;i<12;i++){
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES (?,?,22,'{}','{}',1,1,'approved','harbor')").bind(200000+i,'role-'+i).run();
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
