import { env } from 'cloudflare:test';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { resetDb, makeMember, restoreUpstream } from './helpers';
import { badgeCollection, setFeaturedBadges, FOUNDER_CUTOFF, VETERAN_END, METRICS, OWNED_LISTED } from '../src/community/badges';
import { communityMaintenance } from '../src/community/service';
import { BADGE_ICONS, BADGE_CATEGORIES } from '../shared/community-badges';
const LOCALES=['zh-Hant','zh-Hans','en','ja','ko'];
let member:string, author:string;
beforeEach(async()=>{
 await resetDb();member=await makeMember(11);author=await makeMember(22);
 // Fresh fixtures join after the founding window so the founder badge is tested deliberately below.
 await env.DB.prepare('UPDATE members SET created_at=?').bind(VETERAN_END+1).run();
});
afterEach(restoreUpstream);
const find=async(who:string,key:string,publicOnly=false)=>(await badgeCollection(env,who,publicOnly)).items.find(b=>b.key===key);
/** Harbor 驗證過的探索角色數（每個角色 10 輪、每天最多 10 個），由徽章統計寫入 */
async function explored(who:string,n:number){await env.DB.prepare("INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at,explored_roles) VALUES (?,1,0,0,0,1,?) ON CONFLICT(member_id) DO UPDATE SET explored_roles=excluded.explored_roles").bind(who,n).run();}
/** 有效互動者（成就第一批）：Harbor 聊過至少 3 輪、註冊滿 3 天；按讚、關注、收藏只算這些人 */
async function established(who:string){await env.DB.prepare("INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at,send_turns) VALUES (?,?,0,0,0,1,3) ON CONFLICT(member_id) DO UPDATE SET send_turns=3").bind(who,Number(who.replace('member-',''))).run();}
const LONG='这是一则超过十个字的认真留言内容';
async function conversations(who:string,n:number){for(let i=0;i<n;i++)await env.DB.prepare("INSERT INTO member_conversations VALUES (?,'arkolink',?,?,1,1)").bind(who,'role-'+i,'conv-'+i).run();}
async function listedCard(id:number,authorNumId:number,extra:Record<string,unknown>={}){
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,featured_at,provider) VALUES (?,?,?,'{}','{}',1,1,'approved',?,'arkolink')").bind(id,'role-'+id,authorNumId,extra.featuredAt??null).run();
}
it('ships a catalog with every locale, an allowlisted icon and a known category',async()=>{
 const wall=await badgeCollection(env,member);
 expect(wall.items.length).toBeGreaterThanOrEqual(29);
 for(const b of wall.items){
  expect(BADGE_ICONS).toContain(b.icon);expect(BADGE_CATEGORIES).toContain(b.category);
  for(const l of LOCALES){expect(b.titles[l],b.key+' title '+l).toBeTruthy();expect(b.descriptions[l],b.key+' description '+l).toBeTruthy();}
 }
 const order=wall.items.map(b=>BADGE_CATEGORIES.indexOf(b.category as typeof BADGE_CATEGORIES[number]));
 expect(order).toEqual([...order].sort((a,b)=>a-b));
 expect(wall.items.every(b=>b.state==='locked')).toBe(true);
});
it('awards milestones on the owner read, shows progress toward the next tier and persists the award',async()=>{
 await conversations(member,10);
 // 修訂表以外的一般舊成就已停止發放（2026-12-02）：沒拿到的不顯示、也不再發
 expect(await find(member,'player_first_play')).toBeUndefined();
 // 開過的對話只算「初次見面」；探險家要 Harbor 驗證過的角色數。
 expect(await find(member,'player_explorer_10')).toMatchObject({state:'locked',progress:{value:0,target:10}});
 await explored(member,10);
 expect(await find(member,'player_explorer_10')).toMatchObject({state:'earned',progress:{value:10,target:10}});
 expect(await find(member,'player_explorer_50')).toMatchObject({state:'locked',progress:{value:10,target:50}});
 const rows=(await env.DB.prepare("SELECT badge,source FROM community_awards WHERE member_id=? ORDER BY badge").bind(member).all()).results;
 expect(rows).toEqual([{badge:'player_explorer_10',source:'metric-v1'},{badge:'player_explorer_3',source:'metric-v1'}]);
 await env.DB.prepare('DELETE FROM member_conversations').run();await explored(member,0);
 // Earned milestones are one-way: losing the counter never revokes them.
 expect(await find(member,'player_explorer_10')).toMatchObject({state:'earned'});
});
it('never evaluates counters on a public read; the daily sweep awards without any owner visit',async()=>{
 await env.DB.prepare('INSERT INTO community_preferences(member_id,public_badges) VALUES (?,1)').bind(member).run();
 await env.DB.prepare("INSERT INTO comments(id,card_id,member_id,content,created_at) VALUES ('p0',100001,?,?,1)").bind(member,LONG).run();
 expect(await find(member,'player_commenter_1',true)).toBeUndefined();
 expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM community_awards').first<{n:number}>())!.n).toBe(0);
 await communityMaintenance(env,Date.UTC(2026,11,15,20,17));
 expect(await find(member,'player_commenter_1',true)).toMatchObject({state:'earned'});
 const wall=await badgeCollection(env,member,true);
 expect(wall.items.every(b=>b.state==='earned'&&!('progress' in b))).toBe(true);
});
it('counts creator milestones by listed, owned, non-copy cards and featured picks',async()=>{
 await listedCard(100001,22);await listedCard(100002,22);await listedCard(100003,22,{featuredAt:5});
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES (100004,'role-4',22,'{}','{}',1,1,'pending','arkolink')").run();
 await listedCard(100005,22);await env.DB.prepare('UPDATE cards SET board_hidden=1 WHERE id=100005').run();
 await env.DB.prepare("INSERT INTO works VALUES ('w1',?,'arkolink','role-100001',1)").bind(author).run();
 await env.DB.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at) VALUES ('w1','arkolink',22,'copy-1',1)").run();
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES (100006,'copy-1',22,'{}','{}',1,1,'approved','arkolink')").run();
 await established(member);await established(author);
 // 作者收藏自己的卡不算（成就第一批）
 for(const [n,who] of [[100001,member],[100002,author],[100003,member]] as const)await env.DB.prepare('INSERT INTO member_favorites VALUES (?,?,1)').bind(who,n).run();
 await env.DB.prepare('INSERT INTO member_follows VALUES (?,?,1)').bind(member,author).run();
 expect(await find(author,'creator_works_3')).toMatchObject({state:'earned',progress:{value:3,target:3}});
 expect(await find(author,'creator_works_10')).toMatchObject({state:'locked',progress:{value:3,target:10}});
 // 修訂表以外的一般舊成就已停止發放（2026-12-02）：沒拿到的不顯示、也不再發
 expect(await find(author,'creator_featured')).toBeUndefined();
 expect(await find(author,'creator_favorited_10')).toMatchObject({state:'locked',progress:{value:2,target:10}});
 expect(await find(author,'creator_followers_10')).toMatchObject({state:'locked',progress:{value:1,target:10}});
 // 關注作者、收藏卡片已停止發放（2026-12-01），沒拿到的不顯示
 expect(await find(member,'player_follows_5')).toBeUndefined();
 expect(await find(member,'player_favorites_10')).toBeUndefined();
 expect(await find(member,'creator_works_3')).toMatchObject({state:'locked',progress:{value:0,target:3}});
});
it('reads listed and featured milestone counts from the owner’s indexed cards', async () => {
 await env.DB.batch([
  env.DB.prepare("INSERT INTO member_connections VALUES ('arkolink','11',?,1),('retired','22',?,1)").bind(author, member),
  env.DB.prepare("INSERT INTO member_identities(provider,external_id,member_id,linked_at) VALUES ('retired','22',?,1)").bind(member),
  env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status,featured_at) VALUES
    (100001,'arkolink','listed',22,1,1,'approved',NULL),
    (100002,'arkolink','linked-featured',11,1,1,'approved',7),
    (100003,'arkolink','hidden',22,1,1,'approved',7),
    (100004,'arkolink','blocked',22,1,1,'approved',7),
    (100005,'arkolink','pending',22,1,1,'pending',7),
    (100006,'retired','other-provider',22,1,1,'approved',7),
    (100007,'arkolink','copied',22,1,1,'approved',7)`),
  env.DB.prepare('UPDATE cards SET board_hidden=1 WHERE id=100003'),
  env.DB.prepare('UPDATE cards SET public_blocked=1 WHERE id=100004'),
  env.DB.prepare("INSERT INTO works VALUES ('badge-work',?,'arkolink','listed',1)").bind(author),
  env.DB.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at) VALUES ('badge-work','arkolink',22,'copied',1)"),
  env.DB.prepare(`WITH RECURSIVE fixture(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM fixture WHERE n<1000)
    INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status,featured_at)
    SELECT 200000+n,'arkolink','unrelated-'||n,2000+n,1,1,'approved',7 FROM fixture`),
 ]);
 for (const [key, filter, counts] of [
  ['works_listed', '', [2, 1, 0]],
  ['works_featured', 'AND c.featured_at IS NOT NULL', [1, 1, 0]],
 ] as const) {
  const {one, timed} = METRICS[key];
  const legacy = `SELECT COUNT(*) FROM ${OWNED_LISTED} ${filter} AND COALESCE(ac.owner_member_id,ai.member_id)=?`;
  for (const [index, owner] of [author, member, 'unknown-member'].entries()) {
   const before = await env.DB.prepare(legacy).bind(owner).all();
   const after = await env.DB.prepare(one).bind(...(timed ? [1, owner] : [owner])).all();
   expect(Object.values(after.results[0])).toEqual([counts[index]]);
   expect(Object.values(after.results[0])).toEqual(Object.values(before.results[0]));
   expect(after.meta.rows_read).toBeLessThan(before.meta.rows_read / 10);
  }
 }
});
it('reads social, profile and tenure milestones from their own tables',async()=>{
 // 留言要 10 個字以上（成就第一批）；刪掉的不算。讚從按讚紀錄算，每位有效互動者最多 3 個。
 for(let i=0;i<3;i++)await env.DB.prepare("INSERT INTO comments(id,card_id,member_id,content,like_count,created_at,deleted_at) VALUES (?,?,?,?,99,1,?)").bind('c'+i,100001+i,member,LONG,i===2?1:null).run();
 const likers:string[]=[];for(let i=0;i<4;i++){const who=await makeMember(300+i);likers.push(who);}
 await env.DB.prepare('UPDATE members SET created_at=? WHERE id LIKE ?').bind(Date.now()-10*86400000,'member-30%').run();
 for(const who of likers){await established(who);for(const c of ['c0','c1','c2'])await env.DB.prepare('INSERT INTO comment_likes(comment_id,member_id,created_at) VALUES (?,?,1)').bind(c,who).run();}
 expect(await find(member,'player_commenter_1')).toMatchObject({state:'earned'});
 expect(await find(member,'player_commenter_10')).toMatchObject({state:'locked',progress:{value:2,target:10}});
 expect(await find(member,'player_liked_10')).toMatchObject({state:'locked',progress:{value:8,target:10}});
 // 修訂表以外的一般舊成就已停止發放（2026-12-02）：沒拿到的不顯示、也不再發
 await env.DB.prepare('UPDATE members SET profile_edited_at=1,created_at=? WHERE id=?').bind(FOUNDER_CUTOFF-1,member).run();
 for(const key of ['member_profile','beta_veteran','member_anniversary'])expect(await find(member,key)).toBeUndefined();
 expect(await find(member,'community_level_5')).toMatchObject({state:'locked',progress:{value:0,target:250,unit:'xp'}});
});
it('lets members feature up to five earned badges',async()=>{
 await conversations(member,1);await explored(member,50);
 await env.DB.prepare("INSERT INTO comments(id,card_id,member_id,content,created_at) VALUES ('d0',100001,?,?,1)").bind(member,LONG).run();
 await explored(member,100);
 await badgeCollection(env,member);
 const five=['player_explorer_3','player_explorer_10','player_explorer_50','player_explorer_100','player_commenter_1'];
 await setFeaturedBadges(env,member,five);
 expect((await badgeCollection(env,member)).featured).toEqual(five);
 await expect(setFeaturedBadges(env,member,[...five,'player_explorer_300'])).rejects.toThrow('community_badge_selection');
});
it('preserves hourly local awards and reconciles missing verified stats once daily',async()=>{
 const fans:string[]=[];for(let i=0;i<10;i++)fans.push(await makeMember(100+i));
 await env.DB.prepare('UPDATE members SET created_at=?').bind(VETERAN_END+1).run();
 for(const fan of fans)await established(fan);
 // creator side: three listed cards (one featured), ten followers, ten saves on those cards
 await listedCard(100001,22);await listedCard(100002,22);await listedCard(100003,22,{featuredAt:5});
 for(const fan of fans){await env.DB.prepare('INSERT INTO member_follows VALUES (?,?,1)').bind(fan,author).run();await env.DB.prepare('INSERT INTO member_favorites VALUES (?,100001,1)').bind(fan).run();}
 // player side: one conversation, one save, ten favorites, five follows, one comment with ten likes
 await conversations(member,1);await explored(member,10);
 await env.DB.prepare("INSERT INTO card_saves (member_id,role_id,key,value,updated_at) VALUES (?,'role-1','slot','{}',1)").bind(member).run();
 for(let i=0;i<10;i++){await listedCard(100010+i,33);await env.DB.prepare('INSERT INTO member_favorites VALUES (?,?,1)').bind(member,100010+i).run();}
 for(const fan of fans.slice(0,5))await env.DB.prepare('INSERT INTO member_follows VALUES (?,?,1)').bind(member,fan).run();
 await env.DB.prepare("INSERT INTO comments(id,card_id,member_id,content,like_count,created_at) VALUES ('c1',100001,?,?,10,1)").bind(member,LONG).run();
 for(const fan of fans)await env.DB.prepare("INSERT INTO comment_likes(comment_id,member_id,created_at) VALUES ('c1',?,1)").bind(fan).run();
 // membership side: profile edited, joined before the founding cutoff and more than a year ago, 250 XP on a linked Discord account
 await env.DB.prepare('UPDATE members SET profile_edited_at=1,created_at=? WHERE id=?').bind(Math.min(FOUNDER_CUTOFF-1,Date.now()-366*86400000),member).run();
 await env.DB.prepare("INSERT INTO community_subjects(discord_id) VALUES ('123456789012345678')").run();
 await env.DB.prepare("INSERT INTO discord_links VALUES (?,'123456789012345678','member','version','active',0)").bind(member).run();
 await env.DB.prepare("INSERT INTO community_xp VALUES ('e1','123456789012345678',1,250,'chat-v1')").run();
 await communityMaintenance(env, Date.UTC(2026,11,15,11,17));
 const awarded=async(who:string)=>(await env.DB.prepare('SELECT badge FROM community_awards WHERE member_id=? ORDER BY badge').bind(who).all<{badge:string}>()).results.map(r=>r.badge);
 expect(await awarded(author)).toEqual(['creator_favorited_10','creator_followers_10','creator_works_3','first_work']);
 expect(await awarded(member)).not.toContain('player_explorer_3');
 await communityMaintenance(env, Date.UTC(2026,11,15,17,17));
 expect(await awarded(member)).not.toContain('player_explorer_3');
 await communityMaintenance(env, Date.UTC(2026,11,15,20,17));
 expect(await awarded(author)).toEqual(['creator_favorited_10','creator_followers_10','creator_works_3','first_work']);
 expect(await awarded(member)).toEqual(['community_level_5','player_commenter_1','player_explorer_10','player_explorer_3','player_liked_10','player_liked_5'].sort());
 // The owner read measures the same tables, so it finds nothing new to award.
 const before=(await env.DB.prepare('SELECT COUNT(*) AS n FROM community_awards').first<{n:number}>())!.n;
 // Live badges (Discord link, booster) are never awards, so they are left out of the comparison.
 for(const who of [member,author]){const wall=await badgeCollection(env,who);expect(wall.items.filter(b=>b.state==='earned'&&!['discord_linked','server_booster'].includes(b.key)).map(b=>b.key).sort()).toEqual(await awarded(who));}
 expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM community_awards').first<{n:number}>())!.n).toBe(before);
});

it('uses replica candidates but rechecks a lost milestone on the primary before granting',async()=>{
 await explored(member,10);
 const log=vi.spyOn(console,'info').mockImplementation(()=>{});
 let reads=0,primaryCount=0;
 const db=new Proxy(env.DB,{get(target,key){
  if(key==='withSession')return (constraint:string)=>{
   expect(constraint).toBe('first-unconstrained');
   const session=target.withSession('first-unconstrained');
   return {prepare(sql:string){return {bind(...args:unknown[]){return {async all(){
    reads++;
    const result=await session.prepare(sql).bind(...args).all();
    if(args.includes('explored_roles'))await explored(member,primaryCount);
    return result;
   }}}}}};
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 try{
  await communityMaintenance({...env,DB:db},Date.UTC(2026,11,15,20,17));
  expect(reads).toBeGreaterThan(1);
  expect((await env.DB.prepare("SELECT badge FROM community_awards WHERE member_id=? AND source='metric-v1'").bind(member).all()).results).toEqual([]);
  expect(log).toHaveBeenCalledWith(expect.objectContaining({event:'badge_reconcile',metric:'explored_roles',candidates:1,issued:0,outcome:'ok'}));
  await explored(member,10);
  primaryCount=3;
  await communityMaintenance({...env,DB:db},Date.UTC(2026,11,16,20,17));
  expect((await env.DB.prepare("SELECT badge FROM community_awards WHERE member_id=? AND source='metric-v1'").bind(member).all()).results).toEqual([{badge:'player_explorer_3'}]);
  expect(log).toHaveBeenCalledWith(expect.objectContaining({event:'badge_reconcile',metric:'explored_roles',candidates:1,issued:1,outcome:'ok'}));
  await explored(author,10);
  await communityMaintenance(env,Date.UTC(2026,11,17,20,17));
  expect(log).toHaveBeenCalledWith(expect.objectContaining({event:'badge_reconcile',metric:'explored_roles',candidates:1,issued:2,outcome:'ok'}));
 }finally{log.mockRestore()}
});

it('drains a capped daily backlog in small primary writes and skips existing awards',async()=>{
 await env.DB.batch([
  env.DB.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<260)
   INSERT INTO members(id,handle,created_at) SELECT printf('e%04d',x),printf('expl%04d',x),1 FROM n`),
  env.DB.prepare(`INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at,explored_roles)
   SELECT id,CAST(substr(id,2) AS INTEGER),0,0,0,1,3 FROM members WHERE id GLOB 'e*'`),
 ]);
 const count=()=>env.DB.prepare("SELECT COUNT(*) n FROM community_awards WHERE badge='player_explorer_3'").first('n');
 await communityMaintenance(env,Date.UTC(2026,11,15,20,17));
 expect(await count()).toBe(256);
 await communityMaintenance(env,Date.UTC(2026,11,16,20,17));
 expect(await count()).toBe(260);
});

it('retains a local award when a fan unlinks before the next daily reconciliation',async()=>{
 for(let i=0;i<10;i++){
  const fan=await makeMember(100+i);
  await env.DB.prepare('UPDATE members SET created_at=1 WHERE id=?').bind(fan).run();
  await established(fan);
  await env.DB.prepare('INSERT INTO member_follows VALUES (?,?,1)').bind(fan,author).run();
 }
 await communityMaintenance(env, Date.UTC(2026,11,31,15,17));
 await env.DB.prepare('DELETE FROM member_follows').run();
 await communityMaintenance(env, Date.UTC(2026,11,31,20,17));
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM community_awards WHERE member_id=? AND badge='creator_followers_10'").bind(author).first('n')).toBe(1);
});

it('reports only committed grants when a later group fails and retries the missing award',async()=>{
 for(let i=0;i<9;i++)await explored(await makeMember(200+i),3);
 await env.DB.prepare(`CREATE TRIGGER reject_second_group BEFORE INSERT ON community_awards
  WHEN NEW.badge='player_explorer_3' AND (SELECT COUNT(*) FROM community_awards WHERE badge=NEW.badge)>=8
  BEGIN SELECT RAISE(ABORT,'stop_second_group'); END`).run();
 const log=vi.spyOn(console,'info').mockImplementation(()=>{});
 try{
  await expect(communityMaintenance(env,Date.UTC(2026,11,15,20,17))).rejects.toThrow('stop_second_group');
  expect(log).toHaveBeenCalledWith(expect.objectContaining({event:'badge_reconcile',metric:'explored_roles',candidates:9,issued:8,outcome:'error'}));
 }finally{
  log.mockRestore();
  await env.DB.prepare('DROP TRIGGER reject_second_group').run();
 }
 await communityMaintenance(env,Date.UTC(2026,11,16,20,17));
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM community_awards WHERE badge='player_explorer_3'").first('n')).toBe(9);
});
