import {env,SELF} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream,testHandle} from './helpers';
import {achievementBoard} from '../src/community/achievement-board';
import {badgeCollection} from '../src/community/badges';
import {levelOf,levelThreshold} from '../shared/achievements';
import {snapshotCache} from '../src/snapshot-cache';
import {BADGE_AP} from '../shared/badge-rarity';
const BADGE_EVENT_AP=BADGE_AP.epic;

let a:string,b:string,c:string;let generation=0;
const oct=Date.parse('2026-10-10T12:00:00+08:00'),nov=Date.parse('2026-11-10T12:00:00+08:00');
beforeEach(async()=>{await resetDb();snapshotCache.namespace=`achievement-board-${++generation}`;a=await makeMember(11);b=await makeMember(22);c=await makeMember(33);});
afterEach(restoreUpstream);
const award=(member:string,badge:string,at=oct)=>env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,?,'test',?)").bind(member,badge,at).run();
async function honor(member:string,id:string,window:'day'|'week'|'month',band:1|3|10,at:number){
 const period=new Date(at+8*3600000).toISOString().slice(0,10);
 await env.DB.prepare('INSERT OR IGNORE INTO rank_settlements(zone,window,period,settled_at,receipt,snapshot) VALUES(?,?,?,?,?,?)').bind('all',window,period,at,'r','{}').run();
 await env.DB.prepare(`INSERT INTO rank_awards(id,card_id,zone,window,period,rank,band,member_id,account_no,amount,awarded_at,status) VALUES(?,?,'all',?,?,?,?,?,11,1000,?,'paid')`).bind(id,Number(id.replace(/\D/g,''))||1,window,period,band,band,member,at).run();
}

it('levels follow 25 × L(L−1)/2 points',()=>{
 expect([1,2,5,10].map(levelThreshold)).toEqual([0,25,250,1125]);
 expect([0,24,25,249,250,1125].map(levelOf)).toEqual([1,1,2,4,5,10]);
});

it('ranks authors by creation and board honors only, counting every repeat and keeping spending and invites out',async()=>{
 await award(a,'creator_works_10');           // rare 15
 await award(a,'invite_100');                 // legendary, never ranked
 await award(a,'player_commenter_100');       // epic, not an author achievement
 await honor(b,'h1','day',1,oct);await honor(b,'h2','day',1,nov); // rare ×2 = 30
 await award(c,'spend_4');                    // never ranked
 const board=await achievementBoard(env,'author','all');
 expect(board.items.map(i=>[i.author.handle,i.ap,i.level])).toEqual([[testHandle(22),30,2],[testHandle(11),15,1]]);
 const october=await achievementBoard(env,'author','2026-10');
 expect(october.items.map(i=>[i.author.handle,i.ap])).toEqual([[testHandle(11),15],[testHandle(22),15]]);
});

it('reads author achievement awards through the badge index without scanning unrelated awards', async () => {
  await env.DB.batch([
    env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1000)
      INSERT INTO members(id,handle,created_at) SELECT 'board-fixture-'||n,'board-fixture-'||n,1 FROM seq`),
    env.DB.prepare(`INSERT INTO community_awards(member_id,badge,source,created_at)
      SELECT id,'player_commenter_100','test',? FROM members WHERE id LIKE 'board-fixture-%'`).bind(oct),
  ]);
  await award(a, 'creator_works_10');
  await award(b, 'creator_works_10', nov);
  await award(c, 'creator_works_10');
  await env.DB.prepare('UPDATE community_awards SET revoked_at=? WHERE member_id=?').bind(nov, c).run();
  await env.DB.prepare('ANALYZE').run();
  let reads = 0;
  let awardQuery: D1PreparedStatement | undefined;
  let previousAwardQuery: D1PreparedStatement | undefined;
  const db = {
    prepare(sql: string) {
      if (!sql.includes('d.category,1 AS n')) return env.DB.prepare(sql);
      return { bind(...values: unknown[]) {
        awardQuery = env.DB.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...values);
        const previous = sql.replace(
          'community_badge_definitions d CROSS JOIN community_awards a ON a.badge=d.key CROSS JOIN members m ON m.id=a.member_id',
          'community_awards a JOIN community_badge_definitions d ON d.key=a.badge JOIN members m ON m.id=a.member_id',
        );
        previousAwardQuery = env.DB.prepare(previous).bind(...values);
        return env.DB.prepare(sql).bind(...values);
      } };
    },
    async batch(statements: D1PreparedStatement[]) {
      const results = await env.DB.batch(statements);
      reads = results[0].meta.rows_read;
      return results;
    },
  } as unknown as D1Database;
  const board = await achievementBoard({ ...env, DB: db }, 'author', '2026-10');
  expect(board.items.map(item => [item.author.handle, item.ap])).toEqual([[testHandle(11), 15]]);
  const monthlyPlan = (await awardQuery!.all<{detail: string}>()).results.map(row => row.detail).join("\n");
  expect(monthlyPlan).toContain('community_awards_badge_time (badge=? AND created_at>? AND created_at<?)');
  expect(reads, monthlyPlan).toBeLessThan(250);
  const total = await achievementBoard({ ...env, DB: db }, 'author', 'all');
  expect(total.items.map(item => [item.author.handle, item.ap])).toEqual([[testHandle(11), 15], [testHandle(22), 15]]);
  const allTimePlan = (await awardQuery!.all<{detail: string}>()).results.map(row => row.detail);
  const awardsSeek = allTimePlan.findIndex(step => step.includes('SEARCH a USING INDEX community_awards_badge_time'));
  expect(awardsSeek).toBeGreaterThanOrEqual(0);
  expect(allTimePlan.findIndex(step => step.startsWith('SEARCH m USING INDEX'))).toBeGreaterThan(awardsSeek);
  // ANALYZE can add a member bloom filter. Compare the actual cost to the old
  // award scan under the same statistics, including that filter's setup reads.
  const previousReads = (await previousAwardQuery!.all()).meta.rows_read;
  expect(reads, allTimePlan.join("\n")).toBeLessThan(previousReads * 0.65);
});

it('refreshes the overall lifetime awards with bounded reads while preserving public membership', async () => {
 await env.DB.batch([
  env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<3000)
    INSERT INTO members(id,handle,created_at) SELECT 'hidden-board-'||n,'hidden-board-'||n,1 FROM seq`),
  env.DB.prepare(`INSERT INTO community_awards(member_id,badge,source,created_at)
    SELECT id,'player_commenter_100','test',? FROM members WHERE id LIKE 'hidden-board-%'`).bind(oct),
  env.DB.prepare('INSERT INTO community_preferences(member_id,public_badges) VALUES(?,1),(?,1),(?,1)').bind(a,b,c),
  env.DB.prepare('INSERT INTO leaderboard_privacy(member_id,anonymous) VALUES(?,1)').bind(b),
 ]);
 await award(a,'player_commenter_100');
 await award(a,'spend_4');
 await award(b,'player_commenter_100');
 await award(c,'creator_works_30');
 await env.DB.prepare('UPDATE community_awards SET expires_at=? WHERE member_id=?').bind(nov,c).run();
 await env.DB.prepare('ANALYZE').run();
 let candidateReads = 0;
 let legacy: D1PreparedStatement | undefined;
 const db = {
  prepare(sql: string) {
   if (!sql.includes('d.category,1 AS n')) return env.DB.prepare(sql);
   return { bind(...values: unknown[]) {
    const previous = sql.replace(
     'community_preferences p CROSS JOIN members m ON m.id=p.member_id CROSS JOIN community_awards a ON a.member_id=m.id CROSS JOIN community_badge_definitions d ON d.key=a.badge',
     'community_awards a JOIN community_badge_definitions d ON d.key=a.badge JOIN members m ON m.id=a.member_id',
    ).replace(' AND p.public_badges=1', ' AND EXISTS(SELECT 1 FROM community_preferences p WHERE p.member_id=m.id AND p.public_badges=1)');
    legacy = env.DB.prepare(previous).bind(...values);
    return env.DB.prepare(sql).bind(...values);
   } };
  },
  async batch(statements: D1PreparedStatement[]) {
   const result = await env.DB.batch(statements);
   candidateReads = result[0].meta.rows_read;
   const before = await legacy!.all();
   expect(result[0].results).toEqual(before.results);
   console.log('overall lifetime award reads', {baseline:before.meta.rows_read, candidate:candidateReads});
   expect(candidateReads).toBeLessThan(before.meta.rows_read * 0.25);
   return result;
  },
 } as unknown as D1Database;
 const board = await achievementBoard({...env,DB:db},'all','all');
 expect(board.items.map(item => [item.author.handle,item.ap])).toEqual([[testHandle(11),40]]);
});

it('lists only members who made their badges public and did not choose to stay anonymous on the overall board',async()=>{
 await award(a,'player_commenter_100');await award(b,'member_profile');await award(c,'creator_works_30');
 await env.DB.batch([a,b,c].map(m=>env.DB.prepare('INSERT INTO community_preferences(member_id,public_badges) VALUES(?,?)').bind(m,m===b?0:1)));
 await env.DB.prepare('INSERT INTO leaderboard_privacy(member_id,anonymous) VALUES(?,1)').bind(c).run();
 expect((await achievementBoard(env,'all','all')).items.map(i=>[i.author.handle,i.ap])).toEqual([[testHandle(11),40]]);
});

it('shows level and author rank on the collection and serves the board publicly',async()=>{
 await award(a,'creator_works_30');await award(b,'creator_works_10');
 const wall=await badgeCollection(env,b);
 expect(wall).toMatchObject({ap:15,level:1,authorRank:2});
 const res=await SELF.fetch('https://c.test/v1/rankings/achievements?board=author&period=all');
 expect(res.status).toBe(200);
 const body=await res.json<{items:{rank:number;author:{handle:string}}[]}>();
 expect(body.items.map(i=>i.author.handle)).toEqual([testHandle(11),testHandle(22)]);
 expect(JSON.stringify(body)).not.toContain('member-');
 for(const q of ['board=spend','period=2019-01','period=2026-13','period=2099-01'])expect((await SELF.fetch(`https://c.test/v1/rankings/achievements?${q}`)).status,q).toBe(400);
});

it('caches each board, period and year separately',async()=>{
 await award(a,'creator_works_30');                                    // author board: a 40
 await env.DB.prepare('INSERT INTO community_preferences(member_id,public_badges) VALUES(?,1)').bind(b).run();
 await award(b,'player_commenter_100');                                // overall board only: b 40
 const get=async(q:string)=>(await (await SELF.fetch(`https://c.test/v1/rankings/achievements?${q}`)).json<{board:string;period:string;items:{author:{handle:string}}[]}>());
 const author=await get('board=author&period=all');
 const overall=await get('board=all&period=all');
 expect([author.board,overall.board]).toEqual(['author','all']);
 expect(overall.items.map(i=>i.author.handle)).toEqual([testHandle(22)]);
 expect((await get('board=author&period=2026-10')).period).toBe('2026-10');
 const annual=await (await SELF.fetch('https://c.test/v1/rankings/annual?zone=all&year=2026')).json<{year:number}>();
 expect(annual.year).toBe(2026);
});

// 聖誕活動：付費才拿得到的通行證徽章（t1–t5）只算外觀，不進成就點、等級與任何成就榜；聖誕精選（pick）照一般活動徽章算。
const PAID_PASS=['event_xmas_2026_t1','event_xmas_2026_t2','event_xmas_2026_t3','event_xmas_2026_t4','event_xmas_2026_t5'];
it('paid pass badges give no points, level or board place; the merit pick badge still counts',async()=>{
 for(const sql of env.TEST_MIGRATIONS.find(m=>m.name.includes('_xmas2026_badges'))!.queries)await env.DB.prepare(sql).run();
 await env.DB.prepare("INSERT INTO community_preferences(member_id,public_badges) VALUES (?,1),(?,1)").bind(a,b).run();
 await award(a,'creator_works_10');await award(b,'creator_works_10');
 const before=await achievementBoard(env,'all','all');
 const wallBefore=await badgeCollection(env,a);
 snapshotCache.namespace=`achievement-board-${++generation}`;
 for(const key of PAID_PASS)await award(a,key);
 await award(b,'event_xmas_2026_pick');
 const board=await achievementBoard(env,'all','all');
 const row=(h:string)=>board.items.find(i=>i.author.handle===h);
 expect(row(testHandle(11))).toMatchObject({ap:before.items.find(i=>i.author.handle===testHandle(11))!.ap});
 expect(row(testHandle(22))!.ap).toBe(15+BADGE_EVENT_AP);
 const wall=await badgeCollection(env,a);
 expect([wall.ap,wall.level]).toEqual([wallBefore.ap,wallBefore.level]);
 expect(wall.items.filter(x=>PAID_PASS.includes(x.key)).map(x=>[x.state,x.ap])).toEqual(PAID_PASS.map(()=>['earned',0]));
 expect((await badgeCollection(env,b)).items.find(x=>x.key==='event_xmas_2026_pick')).toMatchObject({state:'earned',ap:BADGE_EVENT_AP});
});
