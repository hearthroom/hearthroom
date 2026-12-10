import {env} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {rankedMembers,refreshAchievementBoards} from '../src/community/achievement-board';
import {snapshotCache} from '../src/snapshot-cache';
import {opsMetrics} from '../src/ops-metrics';

// 成就榜改成排程預算（2026-12-01 D1 讀副本降級）：整張榜每次要讀約 14.6 萬行，請求時一個時段過期就各機房一起重算，
// 每小時約 160 次。現在由每分鐘的排程只重算超過 30 分鐘的那幾張，請求只讀 KV。
let a:string,b:string;let generation=0;
beforeEach(async()=>{await resetDb();snapshotCache.namespace=`achievement-precompute-${++generation}`;a=await makeMember(11);b=await makeMember(22);});
afterEach(restoreUpstream);
const award=(member:string,badge:string)=>env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,?,'test',?)").bind(member,badge,Date.now()).run();
const apOf=async(member:string)=>(await rankedMembers(env,'author','all')).order.find(r=>r.memberId===member)?.ap??0;

it('serves the stored board without recomputing it on requests',async()=>{
 await award(a,'creator_works_10');
 expect(await apOf(a)).toBe(15);              // the first read computes and stores it
 await award(b,'creator_works_30');           // a request must not pick this up by recomputing
 expect(await apOf(b)).toBe(0);
});

it('recomputes a stored board only once it is older than thirty minutes, and never cold-starts one',async()=>{
 const now=Date.now();
 expect(await apOf(a)).toBe(0);               // stores the author all-time board
 await award(a,'creator_works_10');
 expect(await refreshAchievementBoards(env,now+10*60000)).toBe(0);
 expect(await apOf(a)).toBe(0);
 // only the stored board is refreshed; boards nobody asked for are left to their first request
 expect(await refreshAchievementBoards(env,now+31*60000)).toBe(1);
 expect(await apOf(a)).toBe(15);
 expect(await opsMetrics(env.DB)).toContain('hearthroom_achievement_board_refreshes_total{operation="refresh",outcome="success"} 1');
});

it('computes and stores a board nobody has computed yet',async()=>{
 await award(a,'creator_works_10');
 expect(await apOf(a)).toBe(15);
 await award(b,'creator_works_30');
 expect(await apOf(b)).toBe(0);               // the first read stored it
});
