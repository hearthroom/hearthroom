import {env} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {applyBadgeStats,type BadgeStats} from '../src/badge-stats';
import {badgeCollection,sweepMilestones} from '../src/community/badges';
import {badgeAp,badgeRarity,badgeReward} from '../shared/badge-rarity';
import {rankedMembers} from '../src/community/achievement-board';
import {snapshotCache} from '../src/snapshot-cache';
import {publicCommunityViews} from '../src/community/service';

// 成就第二、三批（owner 2026-11-30）：作者的玩家數與被聊輪數、評分、好評的卡、作者返點、30日パス月數、擴充被公開展示。
const DAY=86400000;
let author:string,player:string;
beforeEach(async()=>{
 await resetDb();author=await makeMember(22);player=await makeMember(11);
 await env.DB.prepare('UPDATE members SET created_at=?').bind(Date.now()-10*DAY).run();
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES (100001,'role-100001',22,'{}','{}',1,1,'approved','arkolink'),(100002,'role-100002',11,'{}','{}',1,1,'approved','arkolink')").run();
});
afterEach(restoreUpstream);
const find=async(who:string,key:string)=>(await badgeCollection(env,who)).items.find(b=>b.key===key);
const awarded=async(who:string)=>(await env.DB.prepare('SELECT badge FROM community_awards WHERE member_id=? ORDER BY badge').bind(who).all<{badge:string}>()).results.map(r=>r.badge);
const stats=(accountNo:number,extra:Partial<BadgeStats>):BadgeStats=>({accountNo,effectiveInvites:0,netTopupUsdMicros:0,consumedCredits:0,complete:true,...extra});
/** 有效互動者：Harbor 寫過至少 3 輪，且註冊滿 3 天（beforeEach 已設 10 天前） */
async function qualify(who:string){
 await env.DB.prepare(`INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at,send_turns) VALUES (?,?,0,0,0,1,3)
  ON CONFLICT(member_id) DO UPDATE SET send_turns=3`).bind(who,Number(who.replace('member-',''))).run();
}
async function raters(n:number,first=1000){const out:string[]=[];for(let i=0;i<n;i++){const m=await makeMember(first+i);await env.DB.prepare('UPDATE members SET created_at=? WHERE id=?').bind(Date.now()-10*DAY,m).run();await qualify(m);out.push(m);}return out;}
const rate=(card:number,who:string,score:number)=>env.DB.prepare('INSERT INTO card_scores(card_id,member_id,score,created_at,updated_at) VALUES (?,?,?,1,1)').bind(String(card),who,score).run();

it('stores Harbor author and plan counts, keeps them on older reads and awards the ladders',async()=>{
 const stored=()=>env.DB.prepare('SELECT author_players,author_turns,author_rebate_purchased,plan_days FROM badge_qualifications WHERE member_id=?').bind(author).first();
 await applyBadgeStats(env,author,stats(22,{authorPlayers:230,authorTurns:12000,authorRebatePurchased:60000,planDays:89}));
 expect(await stored()).toEqual({author_players:230,author_turns:12000,author_rebate_purchased:60000,plan_days:89});
 await applyBadgeStats(env,author,stats(22,{}));   // 舊版 Harbor 沒有這四個欄位
 expect(await stored()).toEqual({author_players:230,author_turns:12000,author_rebate_purchased:60000,plan_days:89});
 await sweepMilestones(env);
 const got=await awarded(author);
 expect(got).toEqual(expect.arrayContaining(['creator_players_50','creator_players_200','creator_turns_1000','creator_turns_10000','creator_earned_10k','creator_earned_50k','supporter_month_1']));
 for(const key of ['creator_players_500','creator_turns_50000','creator_earned_200k','supporter_month_3'])expect(got).not.toContain(key);
 expect(await find(author,'supporter_month_3')).toMatchObject({state:'locked',progress:{value:2,target:3}});   // 89 天＝2 個月
 expect(await find(author,'creator_players_500')).toMatchObject({progress:{value:230,target:500}});
});

it('counts ratings from established members other than the author and finds acclaimed cards',async()=>{
 const fans=await raters(31);
 for(const fan of fans.slice(0,30))await rate(100001,fan,5);
 await rate(100001,fans[30],1);                       // 31 人、平均約 4.87，加權 (15+151)/36≈4.61
 const fresh=await makeMember(2000);await rate(100001,fresh,5);   // 沒聊過，不算
 await qualify(author);await rate(100001,author,5);               // 自己評的不算
 await rate(100002,fans[0],5);                                    // 別人的卡
 expect(await find(author,'creator_rated_50')).toMatchObject({state:'locked',progress:{value:31,target:50}});
 await sweepMilestones(env);
 const got=await awarded(author);
 expect(got).toEqual(expect.arrayContaining(['creator_rated_10','creator_acclaimed_1']));
 expect(got).not.toContain('creator_acclaimed_2');
 expect((await find(author,'creator_acclaimed_1'))?.progress).toBeUndefined();
});

it('needs 4.6 weighted, not the raw average, for the first acclaimed tier',async()=>{
 const fans=await raters(30);
 for(const [i,fan] of fans.entries())await rate(100001,fan,i<25?5:3);   // 平均 4.67，加權 (15+140)/35≈4.43
 await sweepMilestones(env);
 expect(await awarded(author)).not.toContain('creator_acclaimed_1');
});

it('counts extensions shown on other authors cards with at least 20 players',async()=>{
 const mod=(id:string,card:number,by:string,installs:number,state='approved',owner='visible')=>env.DB.prepare(`INSERT INTO workshops(id,card_id,work_id,source_role_id,author_num_id,author_member_id,install_count,moderation_state,owner_state,created_at,updated_at,provider)
  VALUES (?,?,?,?,11,?,?,?,?,1,1,'arkolink')`).bind(id,card,'w-'+id,'role-'+card,by,installs,state,owner).run();
 await mod('a',100001,player,20);                       // 算
 await mod('b',100001,player,19);                       // 不到 20 人
 await mod('c',100001,player,50,'approved','hidden_by_owner');
 await mod('d',100001,player,50,'pending');
 await mod('e',100002,player,50);                       // 自己卡上的
 expect(await find(player,'modder_featured_3')).toMatchObject({progress:{value:1,target:3}});
 await sweepMilestones(env);
 expect(await awarded(player)).toContain('modder_featured_1');
});

it('keeps author rebate badges off the public wall and the achievement board unless shown',async()=>{
 await applyBadgeStats(env,author,stats(22,{authorPlayers:60,authorTurns:0,authorRebatePurchased:10000,planDays:0}));
 await sweepMilestones(env);
 await env.DB.prepare('INSERT INTO community_preferences(member_id,public_badges) VALUES (?,1)').bind(author).run();
 const own=(await badgeCollection(env,author)).items.filter(b=>b.state==='earned').map(b=>b.key);
 expect(own).toEqual(expect.arrayContaining(['creator_earned_10k','creator_players_50']));
 const wall=await badgeCollection(env,author,true);
 expect(wall.items.map(b=>b.key)).toContain('creator_players_50');
 expect(wall.items.map(b=>b.key)).not.toContain('creator_earned_10k');
 expect(wall.featured).not.toContain('creator_earned_10k');
 snapshotCache.namespace=`badges-batch2-${Date.now()}`;
 const board=await rankedMembers(env,'author','all');
 const earned=(await badgeCollection(env,author)).items.filter(b=>b.state==='earned');
 expect(earned.some(b=>b.key==='creator_earned_10k')).toBe(true);
 expect(board.order.find(x=>x.memberId===author)?.ap).toBe(earned.filter(b=>!b.key.startsWith('creator_earned_')).reduce((n,b)=>n+badgeAp(b),0));
 // 留言、個人頁、卡片旁的公開身分：沒選過展示時預設也不帶作者返點與月卡
 await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES (?,'supporter_month_1','metric-v1',1)").bind(author).run();
 const identity=(await publicCommunityViews(env,[author])).get(author)?.badges??[];
 expect(identity).toContain('creator_players_50');
 expect(identity).not.toContain('creator_earned_10k');expect(identity).not.toContain('supporter_month_1');
 await env.DB.prepare('UPDATE community_preferences SET featured_badges=? WHERE member_id=?').bind(JSON.stringify(['creator_earned_10k']),author).run();
 expect((await badgeCollection(env,author,true)).items.map(b=>b.key)).toContain('creator_earned_10k');
});

it('rates the new tiers and pays no credits until the amounts are decided',()=>{
 const r=(key:string,category='creation')=>[badgeRarity({key,category}),badgeReward({key,category})];
 expect(r('creator_players_50')).toEqual(['common',0]);
 expect(r('creator_players_1500')).toEqual(['legendary',0]);
 expect(r('creator_turns_200000')).toEqual(['legendary',0]);
 expect(r('creator_rated_150')).toEqual(['epic',0]);
 expect(r('creator_acclaimed_1')).toEqual(['rare',0]);
 expect(r('creator_acclaimed_3')).toEqual(['legendary',0]);
 expect(r('creator_earned_600k')).toEqual(['legendary',0]);
 expect(r('supporter_month_12','spend')).toEqual(['epic',0]);
 expect(r('modder_featured_10')).toEqual(['epic',0]);
});
