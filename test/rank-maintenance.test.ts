import {env,createExecutionContext,createScheduledController,waitOnExecutionContext} from 'cloudflare:test';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {resetDb,makeMember,restoreUpstream} from './helpers';
import {rankMaintenance,rankPaymentMaintenance,releaseHeldRankPayouts,rankTransport,RANK_CRON} from '../src/rank-maintenance';
import worker from '../src/index';
import {upstream} from '../src/upstream';
import {badgeStatsTransport} from '../src/badge-stats';
import {RANK_RETRY_CRON} from '../src/rank-maintenance';
import {cardRewardTransport} from '../src/card-reward-service';
import {settleRankSnapshot} from '../src/rank-awards';
import {workshopUpstream} from '../src/workshop-gateway';
import {opsMetrics} from '../src/ops-metrics';
let member:string;const at=Date.parse('2026-10-17T00:00:00+08:00'),real={...rankTransport},token=cardRewardTransport.token,statsRead=badgeStatsTransport.read;
beforeEach(async()=>{await resetDb();member=await makeMember(11);cardRewardTransport.token=async()=> 'service-only';});
afterEach(()=>{vi.restoreAllMocks();Object.assign(rankTransport,real);cardRewardTransport.token=token;badgeStatsTransport.read=statsRead;restoreUpstream()});
async function card(){await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,approved_hosted_role_id) VALUES(100001,'rank-source',11,'{}','{}',?,1,'approved','arkolink','rank-hosted')").bind(at+1000).run();await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at) VALUES('rank-first',100001,'arkolink','rank-source','first','approved',?,?)").bind(at,at+1000).run()}

it('keeps a whole monthly cohort pending even if its early entrant is already read for other boards', async () => {
 const early=Date.parse('2026-11-01T12:00:00+08:00'), late=Date.parse('2026-11-29T12:00:00+08:00');
 await env.DB.batch([
  env.DB.prepare(`INSERT INTO cards(id,source_role_id,author_num_id,registered_at,last_synced_at,status,provider)
   VALUES(100001,'early',11,?,1,'approved','arkolink'),(100002,'late',11,?,1,'approved','arkolink')`).bind(early,late),
  env.DB.prepare('INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards'),
  env.DB.prepare(`INSERT INTO rank_settlements(zone,window,period,settled_at,receipt,snapshot) VALUES
   ('clean','day','2026-11-29',1,'clean-day','{}'),('all','day','2026-11-29',1,'all-day','{}'),
   ('clean','week','2026-11-23',1,'clean-week','{}'),('all','week','2026-11-23',1,'all-week','{}')`),
 ]);
 const scores=vi.fn<typeof rankTransport.heats>(async (_env,windows) => windows.map(window => ({...window, heat:150, complete:true})));
 rankTransport.heats=scores;
 const attempts=() => env.DB.prepare("SELECT 1 FROM rank_attempts WHERE window='month'").first();
 await rankMaintenance(env,Date.parse('2026-12-09T21:30:00+08:00'));
 expect(await attempts()).toBeNull();
 expect(scores.mock.calls.flatMap(([,windows])=>windows.map(window=>window.roleId))).toEqual(['early','early']);
 await rankMaintenance(env,Date.parse('2027-01-01T00:00:00+08:00'));
 expect(await attempts()).not.toBeNull();
 expect((await env.DB.prepare("SELECT card_id FROM rank_window_scores WHERE window='month' ORDER BY card_id").all()).results)
  .toEqual([{card_id:100001},{card_id:100002}]);
});

it.each([
 ['day', 1, '2026-12-07'],
 ['week', 7, '2026-11-30'],
 ['month', 30, '2026-11-01'],
] as const)('extends the original %s cohort across midnight after the Dec 8 outage', async (window, days, period) => {
 const duration = days * 86_400_000;
 const originalExpiry = Date.parse('2026-12-08T23:40:00+08:00');
 const published = originalExpiry - duration;
 const originalDue = Date.parse('2026-12-09T00:00:00+08:00');
 const extendedExpiry = originalExpiry + 6 * 3600_000;
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(100001,'dec-outage',11,'{}','{}',?,1,'approved','arkolink','G')").bind(published).run();
 await env.DB.prepare('INSERT INTO rank_publications VALUES(100001,?,?)').bind(published,published).run();
 await env.DB.prepare('INSERT INTO rank_window_scores(card_id,window,from_at,to_at,heat,scored_at) VALUES(100001,?,?,?,?,?)').bind(window,published,originalExpiry,10,originalDue).run();
 const score = vi.fn<typeof rankTransport.heats>(async (_env, windows) => windows.map(request => ({...request,heat:150,complete:true})));
 rankTransport.heats = score;
 const snapshots = () => env.DB.prepare('SELECT zone,period FROM rank_settlements WHERE window=? ORDER BY zone').bind(window).all();
 await rankMaintenance(env, originalDue);
 if (window === 'day') {
  expect(await env.DB.prepare("SELECT value FROM community_settings WHERE key='rank_outage_day_due:2026-12-07'").first('value')).toBe(String(extendedExpiry));
 }
 expect((await snapshots()).results).toEqual([]);
 await rankMaintenance(env, extendedExpiry - 1);
 expect((await snapshots()).results).toEqual([]);
 await rankMaintenance(env, extendedExpiry);
 expect(score.mock.calls.flatMap(([, windows]) => windows)).toContainEqual({
  roleId:'dec-outage', from:new Date(published).toISOString(), to:new Date(extendedExpiry).toISOString(), formula:'v2',
 });
 expect(await env.DB.prepare('SELECT to_at,heat FROM rank_window_scores WHERE card_id=100001 AND window=?').bind(window).first()).toEqual({to_at:extendedExpiry,heat:150});
 expect((await snapshots()).results).toEqual([{zone:'all',period},{zone:'clean',period}]);
});

it('records the Dec 8 delay, replaces stale scores and retains the first-publication cohort', async () => {
 const published = Date.parse('2026-12-08T14:30:00+08:00');
 const midnight = Date.parse('2026-12-10T00:00:00+08:00');
 const exposureOnly = Date.parse('2026-12-08T08:00:00+08:00');
 const due = Date.parse('2026-12-08T21:30:00+08:00') + 86_400_000;
 const late = Date.parse('2026-12-08T23:23:17+08:00');
 const lateDue = late + 86_400_000 + 3_600_000;
 for (const [id, roleId, at] of [[100001,'stacked',published],[100002,'new-only',late],[100003,'exposure-only',exposureOnly]] as const) {
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(?,?,11,'{}','{}',?,1,'approved','arkolink','G')").bind(id,roleId,at).run();
  await env.DB.prepare('INSERT INTO rank_publications VALUES(?,?,?)').bind(id,at,at).run();
 }
 await env.DB.prepare("INSERT INTO rank_window_scores(card_id,window,from_at,to_at,heat,scored_at) VALUES(100001,'day',?,?,10,?)").bind(published,due-3_600_000,due).run();
 await env.DB.prepare(`INSERT INTO moderation_events
   (id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id)
   VALUES('credit','arkolink','exposure-only','qa','compensate','fixture','','',?,'test')`).bind(exposureOnly).run();
 await env.DB.prepare("INSERT INTO moderation_compensation(event_id,provider,source_role_id,board,milliseconds) VALUES('credit','arkolink','exposure-only','day',?)").bind(2 * 3_600_000).run();
 await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('dec8_rank_outage_exposure_started','{}',?)")
  .bind(Date.parse('2026-12-08T19:45:50+08:00')).run();
 const scores = vi.fn<typeof rankTransport.heats>(async (_env, windows) => windows.map(request => ({...request,heat:150,complete:true})));
 rankTransport.heats = scores;
 await rankMaintenance(env, midnight - 60_000);
 expect(await env.DB.prepare("SELECT value FROM community_settings WHERE key='rank_outage_day_due:2026-12-08'").first('value')).toBe(String(lateDue));
 await rankMaintenance(env, midnight);
 expect(scores).not.toHaveBeenCalled();
 expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM rank_settlements WHERE window='day'").first('n')).toBe(0);
 await rankMaintenance(env, lateDue);
 expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM rank_settlements WHERE window='day'").first('n')).toBe(2);
 expect(scores.mock.calls.flatMap(([, windows]) => windows).map(w => [w.roleId, Date.parse(w.to)])).toEqual([
  ['exposure-only',exposureOnly+86_400_000+7*3_600_000],['stacked',due],['new-only',lateDue],
 ]);
 expect((await env.DB.prepare("SELECT DISTINCT period FROM rank_awards WHERE window='day'").all()).results).toEqual([{period:'2026-12-08'}]);
});

it('extends both Nov 20 daily awards only for cards already on the board at outage start', async () => {
 const local = (time: string) => Date.parse(`${time}+08:00`);
 const previous = local('2026-11-19T23:59:00');
 const affected = local('2026-11-20T21:20:00');
 const after = affected + 1;
 const next = local('2026-11-21T00:00:00');
 const originalDue = local('2026-11-22T00:00:00');
 const extendedEnd = local('2026-11-22T03:20:00');
 const configured = {...env, NOV_20_DAILY_RANK_EXTENSION_MINUTES:'360'};
 for (const [id, roleId, publishedAt] of [[100001,'previous',previous],[100002,'affected',affected],[100003,'next',next],[100004,'after',after]] as const) {
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(?,?,11,'{}','{}',?,1,'approved','arkolink','G')").bind(id,roleId,publishedAt).run();
  await env.DB.prepare('INSERT INTO rank_publications VALUES(?,?,?)').bind(id,publishedAt,publishedAt).run();
 }
 await env.DB.prepare("INSERT INTO rank_window_scores(card_id,window,from_at,to_at,heat,scored_at) VALUES(100002,'day',?,?,1,?)").bind(affected,affected+86400000,originalDue).run();
 let complete = false;
 const calls: {roleId:string; from:string; to:string; formula?:'v2'}[] = [];
 rankTransport.heats = async (_env, windows) => {
  calls.push(...windows);
  return windows.map(window => ({...window,heat:window.roleId==='after'?10:350,complete:window.roleId!=='affected'||complete}));
 };
 const awards = async () => (await env.DB.prepare("SELECT card_id,zone,period,amount FROM rank_awards WHERE window='day' ORDER BY period,zone").all()).results;
 await rankMaintenance(configured,originalDue);
 await rankMaintenance(configured,extendedEnd-1);
 expect(calls.map(call => [call.roleId,Date.parse(call.to)])).toEqual([['previous',previous+86400000]]);
 expect((await awards()).map(row=>row.period)).toEqual(['2026-11-19','2026-11-19']);
 await rankMaintenance(configured,extendedEnd);
 expect(calls.find(call=>call.roleId==='affected')).toEqual({roleId:'affected',from:new Date(affected).toISOString(),to:new Date(extendedEnd).toISOString(),formula:'v2'});
 expect(calls.find(call=>call.roleId==='after')).toMatchObject({to:new Date(after+86400000).toISOString()});
 expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='day' AND outcome='pending'").first('value')).toBe(1);
 expect((await awards()).map(row=>row.period)).not.toContain('2026-11-20');
 complete = true;
 await rankMaintenance(configured,extendedEnd+60_000);
 await rankMaintenance(configured,extendedEnd+120_000);
 expect(await env.DB.prepare("SELECT to_at,heat FROM rank_window_scores WHERE card_id=100002 AND window='day'").first()).toEqual({to_at:extendedEnd,heat:350});
 expect((await awards()).filter(row=>row.period==='2026-11-20')).toEqual([
  {card_id:100002,zone:'all',period:'2026-11-20',amount:5000},
  {card_id:100002,zone:'clean',period:'2026-11-20',amount:5000},
 ]);
 expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='day' AND outcome='success'").first('value')).toBe(4);
 await rankMaintenance(configured,local('2026-11-23T00:00:00'));
 expect(calls.filter(call=>call.roleId==='next').map(call=>Date.parse(call.to))).toEqual([next+86400000]);
});

it('preserves an earlier Nov 20 settlement and holds the other zone when its score window changed', async () => {
 const published = Date.parse('2026-11-20T21:15:00+08:00');
 const due = Date.parse('2026-11-22T04:00:00+08:00');
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(100001,'already-scored',11,'{}','{}',?,1,'approved','arkolink','G')").bind(published).run();
 await env.DB.prepare('INSERT INTO rank_publications VALUES(100001,?,?)').bind(published,published).run();
 await env.DB.prepare("INSERT INTO rank_window_scores(card_id,window,from_at,to_at,heat,scored_at) VALUES(100001,'day',?,?,20,?)").bind(published,published+86400000,due).run();
 await settleRankSnapshot(env,{zone:'clean',window:'day',period:'2026-11-20',now:due,cards:[{id:100001,heat:20,talkNum:0,registeredAt:published,adult:false,memberId:member,accountNo:11}]});
 const pull = vi.spyOn(rankTransport,'heats');
 await rankMaintenance({...env,NOV_20_DAILY_RANK_EXTENSION_MINUTES:'240'},due);
 expect(pull).not.toHaveBeenCalled();
 expect((await env.DB.prepare("SELECT zone FROM rank_settlements WHERE window='day'").all()).results).toEqual([{zone:'clean'}]);
 expect(await env.DB.prepare("SELECT to_at FROM rank_window_scores WHERE window='day'").first('to_at')).toBe(published+86400000);
});

it('waits for complete original windows, settles both boards once and never substitutes cumulative heat',async()=>{
 await card();let complete=false;rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:150,complete}));
 await rankMaintenance(env,at+3*86400000);expect(await env.DB.prepare('SELECT published_at FROM rank_publications WHERE card_id=100001').first('published_at')).toBe(at+1000);expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(0);
 complete=true;await rankMaintenance(env,at+3*86400000);await rankMaintenance(env,at+3*86400000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards').first('n')).toBe(2);
 await env.DB.prepare('UPDATE cards SET registered_at=? WHERE id=100001').bind(at+86400000).run();
 await rankMaintenance(env,at+4*86400000);expect(await env.DB.prepare('SELECT published_at FROM rank_publications WHERE card_id=100001').first('published_at')).toBe(at+1000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards').first('n')).toBe(2);
});
it('recovers a lost payment response using the same durable key, amount, recipient and dedicated service bearer',async()=>{
 await settleRankSnapshot(env,{zone:'clean',window:'day',period:'2026-10-17',now:at+3*86400000,cards:[{id:100001,heat:100,talkNum:1,registeredAt:at,adult:false,memberId:member,accountNo:11}]});
 const remote=new Map<string,unknown>();let attempts=0;
 rankTransport.pay=async(_env,bearer,input)=>{expect(bearer).toBe('service-only');expect(input.amount).toBe(5000);expect(input.accountNo).toBe(11);remote.set(input.key,input);attempts++;if(attempts===1)throw new Error('response lost');return input};
 await rankPaymentMaintenance(env,at+3*86400000);expect(await env.DB.prepare('SELECT status FROM rank_awards').first('status')).toBe('pending');
 await rankPaymentMaintenance(env,at+3*86400000+120000);await rankPaymentMaintenance(env,at+3*86400000+240000);
 expect(await env.DB.prepare('SELECT status FROM rank_awards').first('status')).toBe('paid');expect(remote.size).toBe(1);expect(attempts).toBe(2);
});
it('runs cohort settlement on its dedicated daily schedule without borrowing the unrelated card sync budget',async()=>{
 await card();rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 let detailReads=0;upstream.fetchRole=async()=>{detailReads++;throw new Error('unrelated sync')};
 const ctx=createExecutionContext();await worker.scheduled(createScheduledController({cron:RANK_CRON,scheduledTime:at+3*86400000}),env,ctx);await waitOnExecutionContext(ctx);
 expect(detailReads).toBe(0);expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards').first('n')).toBe(2);
});
it('uses a new payment path that old Providers reject and verifies the returned pool identity',async()=>{
 const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({poolKey:'default',key:'rank-fixture',accountNo:11,amount:5000}),{status:200}));
 await expect(rankTransport.pay(env,'service-only',{key:'rank-fixture',accountNo:11,amount:5000,campaignRef:'rank:fixture',contentRef:'100001'})).rejects.toThrow('rank_payment_wrong_pool');
 expect(String(fetch.mock.calls[0][0])).toContain('/open/v1/campaign-pools/leaderboard/payouts');
});
it('holds settlement when an approved possible entrant has no original publication proof',async()=>{
 await card();await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES(100002,'unknown-first',11,'{}','{}',?,1,'approved','arkolink')").bind(at+2000).run();
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 await rankMaintenance(env,at+3*86400000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(0);
});
it('separates scoring, payment and private-stat refresh into bounded scheduled invocations',async()=>{
 vi.spyOn(workshopUpstream,'pullOutbox').mockResolvedValue({events:[]});
 await card();rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 let payments=0,refreshes=0;rankTransport.pay=async(_env,_token,input)=>{payments++;return input};badgeStatsTransport.read=async()=>{refreshes++;return [{accountNo:11,effectiveInvites:3,netTopupUsdMicros:5000000,consumedCredits:30000,complete:true}]};
 for(let phase=0;phase<3;phase++){
  const ctx=createExecutionContext();await worker.scheduled(createScheduledController({cron:RANK_RETRY_CRON,scheduledTime:at+3*86400000+phase*60000}),env,ctx);await waitOnExecutionContext(ctx);
  if(phase===0){expect(payments).toBe(0);expect(refreshes).toBe(0)}
 }
 expect(payments).toBe(2);expect(refreshes).toBe(1);
});
it('resumes a large cohort across bounded heat batches and never awards a partial prefix',async()=>{
 const ids=JSON.stringify(Array.from({length:201},(_,i)=>i));
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) SELECT 100001+value,'large-'||value,11,'{}','{}',?+value,1,'approved','arkolink' FROM json_each(?)").bind(at,ids).run();
 await env.DB.prepare('INSERT INTO rank_publications SELECT id,registered_at,? FROM cards').bind(at).run();
 let calls=0;rankTransport.heats=async(_env,windows)=>{calls++;return windows.map(w=>({...w,heat:100,complete:true}))};
 await rankMaintenance(env,at+3*86400000,1);expect(calls).toBe(1);expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards').first('n')).toBe(0);
 await rankMaintenance(env,at+3*86400000+60000,1);expect(calls).toBe(2);expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards').first('n')).toBe(20);
});

it('uses the latest actual entrant maturity without settling an early prefix',async()=>{
 await card();
 const late=at+1*86400000+1000;
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES(100002,'late',11,'{}','{}',?,1,'approved','arkolink')").bind(late).run();
 await env.DB.prepare('INSERT INTO rank_publications VALUES(100002,?,?)').bind(late,at).run();
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 await rankMaintenance(env,at+8*86400000);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_settlements WHERE window='week'").first('n')).toBe(0);
 await rankMaintenance(env,at+9*86400000);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_settlements WHERE window='week'").first('n')).toBe(2);
});

it('does not let an excluded test author with unknown publication hold other cohorts',async()=>{
 await card();const tester=await makeMember(22);await env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(tester).run();
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES(100002,'test-unknown',22,'{}','{}',?,1,'approved','arkolink')").bind(at+2000).run();
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 await rankMaintenance(env,at+3*86400000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(2);
});

it('preserves the proven first approval when correction rejects that submission but leaves a replacement public',async()=>{
 await card();await env.DB.prepare("DELETE FROM review_submissions WHERE id='rank-first'").run();await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at) VALUES('corrected-first',100001,'arkolink','rank-source','first','rejected',?,?)").bind(at,at+1000).run();await env.DB.prepare("INSERT INTO review_corrections(operation_id,submission_id,actor_member_id,actor_role,note,original_decided_at,created_at,state) VALUES('rank-correction','corrected-first',?,'manager','fixture',?,?,'complete')").bind(member,at+1000,at+2000).run();
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 await rankMaintenance(env,at+3*86400000);
 expect(await env.DB.prepare('SELECT published_at FROM rank_publications WHERE card_id=100001').first('published_at')).toBe(at+1000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(2);
});
it('excludes explicitly unavailable works but holds a missing score with no visibility confirmation',async()=>{
 await card();
 rankTransport.heats=async(_env,windows)=>[];
 await rankMaintenance(env,at+3*86400000);expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(0);
 rankTransport.heats=async(_env,windows)=>Object.assign([],{unavailable:windows});
 await rankMaintenance(env,at+3*86400000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(2);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards').first('n')).toBe(0);
 const snapshot=await env.DB.prepare('SELECT snapshot FROM rank_settlements LIMIT 1').first<string>('snapshot');expect(JSON.parse(snapshot!).excludedCardIds).toEqual([100001]);
});

it('settles native Harbor day and week cohorts from 2026-09-24 with held payouts, skips pre-09/24 and September month, and includes early October cards in October month',async()=>{
 const sep7=Date.parse('2026-09-07T02:00:00+08:00'),sep17=Date.parse('2026-09-17T12:00:00+08:00'),sep25=Date.parse('2026-09-25T12:00:00+08:00'),oct8=Date.parse('2026-10-08T12:00:00+08:00'),oct31=Date.parse('2026-10-31T12:00:00+08:00');
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(100050,'sep7-no-pub',11,'{}','{}',?,1,'approved','arkolink','G'),(100060,'sep17-lt',11,'{}','{}',?,1,'approved','arkolink','G'),(100076,'sep25-r',11,'{}','{}',?,1,'approved','arkolink','R'),(100088,'oct8-g',11,'{}','{}',?,1,'approved','arkolink','G'),(100099,'oct31-g',11,'{}','{}',?,1,'approved','arkolink','G')").bind(sep7,sep17,sep25,oct8,oct31).run();
 await env.DB.prepare('INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES(100060,?,?),(100076,?,?),(100088,?,?),(100099,?,?)').bind(sep17,sep17,sep25,sep25,oct8,oct8,oct31,oct31).run();
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:w.roleId==='sep25-r'?31804:w.roleId==='oct8-g'?500:100,complete:true}));
 const nov15=Date.parse('2026-11-15T12:00:00+08:00');
 for(let i=0;i<3;i++)await rankMaintenance(env,nov15+i*60000);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards WHERE card_id IN(100050,100060)').first('n')).toBe(0);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_settlements WHERE window='month' AND period='2026-09-01'").first('n')).toBe(0);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_settlements WHERE window='month' AND period='2026-10-01'").first('n')).toBe(0);
 const c76=(await env.DB.prepare('SELECT zone,window,period,band,payout_hold FROM rank_awards WHERE card_id=100076 ORDER BY window').all()).results;
 expect(c76).toEqual([
  {zone:'all',window:'day',period:'2026-09-25',band:1,payout_hold:1},
  {zone:'all',window:'week',period:'2026-09-21',band:1,payout_hold:1},
 ]);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_awards WHERE card_id=100088 AND payout_hold=1').first('n')).toBe(4);
 const dec2=Date.parse('2026-12-02T00:00:00+08:00');
 await rankMaintenance(env,dec2);
 const octMonth=(await env.DB.prepare("SELECT card_id,zone,band,payout_hold FROM rank_awards WHERE window='month' AND period='2026-10-01' ORDER BY zone").all()).results;
 expect(octMonth).toEqual([
  {card_id:100088,zone:'all',band:1,payout_hold:0},
  {card_id:100088,zone:'clean',band:1,payout_hold:0},
 ]);
});

it('supplements cross-boundary week 2026-10-12, skips held payouts during payment runs, and reserves a one-time idempotent payout release',async()=>{
 const preAuthor=await makeMember(22),oct16=Date.parse('2026-10-16T12:00:00+08:00'),nov15=Date.parse('2026-11-15T12:00:00+08:00');
 const postCards=Array.from({length:10},(_,i)=>({id:100011+i,heat:100-i,talkNum:5,registeredAt:at+1000+i,adult:true,memberId:member,accountNo:11}));
 for(const c of postCards){
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(?,?,11,'{}','{}',?,1,'approved','arkolink','R')").bind(c.id,`post-${c.id}`,c.registeredAt).run();
  await env.DB.prepare('INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES(?,?,?)').bind(c.id,c.registeredAt,c.registeredAt).run();
  await env.DB.prepare("INSERT INTO rank_window_scores(card_id,window,from_at,to_at,heat,scored_at,excluded) VALUES(?,'week',?,?,?,?,'0')").bind(c.id,c.registeredAt,c.registeredAt+7*86400000,c.heat,nov15).run();
 }
 for(const zone of ['clean','all']as const)await settleRankSnapshot(env,{zone,window:'week',period:'2026-10-12',now:nov15-86400000,cards:postCards});
 await env.DB.prepare("UPDATE rank_awards SET status='paid',paid_at=?").bind(nov15-86400000).run();
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) VALUES(100070,'pre-hit',22,'{}','{}',?,1,'approved','arkolink','R'),(100071,'pre-miss',22,'{}','{}',?,1,'approved','arkolink','R')").bind(oct16,oct16+1000).run();
 await env.DB.prepare('INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES(100070,?,?),(100071,?,?)').bind(oct16,oct16,oct16+1000,oct16+1000).run();
 let heatCalls=0,payCalls=0;
 rankTransport.heats=async(_env,windows)=>{heatCalls++;return windows.map(w=>({...w,heat:w.roleId==='pre-hit'?95:10,complete:true}))};
 rankTransport.pay=async(_env,_token,input)=>{payCalls++;return input};
 expect((await releaseHeldRankPayouts(env,nov15)).status).toBe('settlement_incomplete');
 for(let i=0;i<3;i++)await rankMaintenance(env,nov15+i*60000);
 const callsAfterSettle=heatCalls;
 await rankMaintenance(env,nov15+300000);
 expect(heatCalls).toBe(callsAfterSettle);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_awards WHERE window='week' AND period='2026-10-12' AND status='paid'").first('n')).toBe(10);
 expect(await env.DB.prepare("SELECT rank,band,amount,payout_hold FROM rank_awards WHERE card_id=100070 AND window='week'").first()).toEqual({rank:7,band:10,amount:10000,payout_hold:1});
 expect(await env.DB.prepare("SELECT rank,band,amount,payout_hold FROM rank_awards WHERE card_id=100070 AND window='day'").first()).toEqual({rank:1,band:1,amount:5000,payout_hold:1});
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM community_awards WHERE member_id=? AND source='rank-v1'").bind(preAuthor).first('n')).toBe(2);
 const plan=(await env.DB.prepare("EXPLAIN QUERY PLAN SELECT id FROM rank_awards WHERE status='pending' AND payout_hold=0 AND (attempted_at IS NULL OR attempted_at<=?) ORDER BY attempted_at IS NOT NULL,attempted_at,awarded_at,id LIMIT 5").bind(nov15).all<{detail:string}>()).results.map(r=>r.detail).join('\n');
 expect(plan).toContain('rank_awards_payable');
 await rankPaymentMaintenance(env,nov15+360000);
 await rankPaymentMaintenance(env,nov15+420000);
 await rankPaymentMaintenance(env,nov15+480000);
 expect(payCalls).toBe(10);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_awards WHERE card_id=100070 AND status='pending' AND payout_hold=1").first('n')).toBe(2);
 await rankPaymentMaintenance({...env,RANK_PRE_LAUNCH_PAYOUTS_ENABLED:'true'},nov15+540000);
 expect(payCalls).toBe(12);
 expect(await releaseHeldRankPayouts(env,nov15+600000)).toEqual({status:'already_released',awardCount:2,totalAmount:15000});
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_awards WHERE card_id=100070 AND status='paid'").first('n')).toBe(2);
});
it('asks for heat v2 per cohort and never settles a v2 window on an answer without that formula',async()=>{
 const dec2=Date.parse('2026-11-19T10:00:00+08:00');
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,approved_hosted_role_id) VALUES(100001,'v2-source',11,'{}','{}',?,1,'approved','arkolink','v2-hosted')").bind(dec2).run();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at) VALUES('v2-first',100001,'arkolink','v2-source','first','approved',?,?)").bind(dec2,dec2).run();
 const asked:{formula?:string}[]=[];
 // An older Provider ignores the field and answers without it.
 rankTransport.heats=async(_env,windows)=>{asked.push(...windows);return windows.map(({formula:_f,...w})=>({...w,heat:100,complete:true}))};
 const dayDone=Date.parse('2026-11-21T00:00:00+08:00');
 await rankMaintenance(env,dayDone);
 expect(asked.length).toBeGreaterThan(0);expect(asked.every(w=>w.formula==='v2')).toBe(true);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_window_scores').first('n')).toBe(0);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_settlements').first('n')).toBe(0);
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:100,complete:true}));
 await rankMaintenance(env,dayDone+60000);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_settlements WHERE window='day'").first('n')).toBe(2);
});

/** Months of 30-day windows are what a slow Provider times out on; `slow` cards time out in any request that carries them. */
async function cohortOfCards(count:number,published=Date.parse('2026-11-05T12:00:00+08:00')){
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating) SELECT 100001+value,'c-'||(100001+value),11,'{}','{}',?+value,1,'approved','arkolink','G' FROM json_each(?)").bind(published,JSON.stringify(Array.from({length:count},(_,i)=>i))).run();
 await env.DB.prepare('INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards').run();
 // The day and week boards of these cards are settled already; only the month is due.
 await env.DB.prepare("INSERT INTO rank_settlements(zone,window,period,settled_at,receipt,snapshot) SELECT z.value,json_extract(w.value,'$[0]'),json_extract(w.value,'$[1]'),1,z.value||w.key,'{}' FROM json_each('[\"clean\",\"all\"]') z,json_each(?) w").bind(JSON.stringify([['day','2026-11-05'],['week','2026-11-02']])).run();
}
const monthDue=Date.parse('2027-01-01T00:00:00+08:00'),tick=180_000;
const isMonth=(w:{from:string;to:string})=>Date.parse(w.to)-Date.parse(w.from)>=30*86_400_000;
const settledMonths=async()=>(await env.DB.prepare("SELECT zone,period FROM rank_settlements WHERE window='month' ORDER BY zone").all()).results;
const monthAwards=async()=>(await env.DB.prepare("SELECT card_id,zone,rank FROM rank_awards WHERE window='month' ORDER BY zone,rank").all<{card_id:number;zone:string;rank:number}>()).results;
const heatOf=(roleId:string)=>1000-(Number(roleId.slice(2))-100000);

it('settles a month whose requests time out at the size the board used to ask for',async()=>{
 await cohortOfCards(230);
 const sizes:number[]=[];
 rankTransport.heats=async(_env,windows)=>{sizes.push(windows.length);if(windows.length>10)throw new Error('timeout');return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:true}));};
 let runs=0;for(;runs<40&&!(await settledMonths()).length;runs++)await rankMaintenance(env,monthDue+runs*tick);
 expect(await settledMonths()).toEqual([{zone:'all',period:'2026-11-01'},{zone:'clean',period:'2026-11-01'}]);
 expect((await monthAwards()).filter(a=>a.zone==='all').map(a=>a.card_id)).toEqual(Array.from({length:10},(_,i)=>100001+i));
 // One failure at most per run, and the working size is remembered instead of failing again from the top.
 expect(sizes.filter(size=>size>10).length).toBeLessThanOrEqual(runs/2+1);
 const calls=sizes.length;await rankMaintenance(env,monthDue+runs*tick);
 expect(sizes.length).toBe(calls);expect(await monthAwards()).toHaveLength(20);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM community_settings WHERE key LIKE 'rank_fetch:%'").first('n')).toBe(0);
});

it('keeps scoring the other cards while one card times out, holds the board without it and settles once when it answers',async()=>{
 await cohortOfCards(60);
 let slow=true,failures=0;
 // The slow card is the hottest one: dropping it or scoring it 0 would hand its prize to someone else.
 rankTransport.heats=async(_env,windows)=>{if(slow&&windows.some(w=>w.roleId==='c-100001')){failures++;throw new Error('timeout');}return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:true}));};
 for(let run=0;run<14;run++){const before=failures;await rankMaintenance(env,monthDue+run*tick);expect(failures-before).toBeLessThanOrEqual(1);}
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_window_scores WHERE window='month'").first('n')).toBe(59);
 expect(await settledMonths()).toEqual([]);expect(await monthAwards()).toEqual([]);
 slow=false;await rankMaintenance(env,monthDue+14*tick);await rankMaintenance(env,monthDue+15*tick);
 expect(await settledMonths()).toHaveLength(2);
 const awards=await monthAwards();expect(awards).toHaveLength(20);
 expect(awards.filter(a=>a.rank===1).map(a=>a.card_id)).toEqual([100001,100001]);
 const pay=vi.fn<typeof rankTransport.pay>(async(_env,_token,input)=>input);rankTransport.pay=pay;
 for(let run=0;run<6;run++)await rankPaymentMaintenance(env,monthDue+(16+run)*tick);
 expect(pay).toHaveBeenCalledTimes(20);expect(new Set(pay.mock.calls.map(([,,input])=>input.key)).size).toBe(20);
});

it('stores the finished scores of a request in which one card is incomplete',async()=>{
 await cohortOfCards(20);let complete=false;
 rankTransport.heats=async(_env,windows)=>windows.map(w=>({...w,heat:heatOf(w.roleId),complete:complete||w.roleId!=='c-100003'}));
 await rankMaintenance(env,monthDue);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_window_scores WHERE window='month'").first('n')).toBe(19);
 expect(await settledMonths()).toEqual([]);
 complete=true;await rankMaintenance(env,monthDue+tick);
 expect(await settledMonths()).toHaveLength(2);expect(await monthAwards()).toHaveLength(20);
});

it('excludes nobody and recovers by itself after the Provider was down for hours',async()=>{
 await cohortOfCards(60);let down=true,calls=0;
 rankTransport.heats=async(_env,windows)=>{calls++;if(down)throw new Error('down');return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:true}));};
 for(let run=0;run<40;run++)await rankMaintenance(env,monthDue+run*tick);
 expect(calls).toBe(40);
 expect(await env.DB.prepare('SELECT COUNT(*) n FROM rank_window_scores').first('n')).toBe(0);
 down=false;let runs=40;for(;runs<60&&!(await settledMonths()).length;runs++)await rankMaintenance(env,monthDue+runs*tick);
 expect(await settledMonths()).toHaveLength(2);
 expect(JSON.parse((await env.DB.prepare("SELECT snapshot FROM rank_settlements WHERE window='month' LIMIT 1").first<string>('snapshot'))!).excludedCardIds).toEqual([]);
});

it('gives the short boards their requests before a month that would use them all',async()=>{
 await cohortOfCards(250);
 await env.DB.prepare("DELETE FROM rank_settlements").run();
 // The month waited longest, so it would otherwise go first.
 await env.DB.prepare("INSERT INTO rank_attempts VALUES('day','2026-11-05',2),('week','2026-11-02',2),('month','2026-11-01',1)").run();
 rankTransport.heats=async(_env,windows)=>{if(windows.some(isMonth)&&windows.length>20)throw new Error('timeout');return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:true}));};
 await rankMaintenance(env,monthDue);
 expect((await env.DB.prepare("SELECT DISTINCT window FROM rank_settlements ORDER BY window").all()).results).toEqual([{window:'day'},{window:'week'}]);
});

it('reports which board is more than six hours past due, and only then',async()=>{
 await cohortOfCards(3);
 rankTransport.heats=async()=>{throw new Error('timeout');};
 // The last card of the cohort came out on 11-05, so its 30 days and the month are over at the start of 12-06.
 const due=Date.parse('2026-12-06T00:00:00+08:00'),overdue=(board:string)=>`hearthroom_rank_settlements_total{operation="${board}",outcome="overdue"}`;
 await rankMaintenance(env,due+5*3600_000);
 const early=await opsMetrics(env.DB);
 expect(early).toContain('hearthroom_rank_settlements_total{operation="month",outcome="pending"} 1');expect(early).not.toContain(overdue('month'));
 await rankMaintenance(env,due+7*3600_000);
 const late=await opsMetrics(env.DB);
 expect(late).toContain(`${overdue('month')} 1`);expect(late).not.toContain(overdue('day'));expect(late).not.toContain(overdue('week'));
});

it('stops asking for heat after half a minute and carries on in the next run',async()=>{
 await cohortOfCards(100);let clock=Date.now(),calls=0;
 vi.spyOn(Date,'now').mockImplementation(()=>clock);
 rankTransport.heats=async(_env,windows)=>{calls++;clock+=9_000;return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:true}));};
 await rankMaintenance(env,monthDue);expect(calls).toBe(4);expect(await settledMonths()).toEqual([]);
 await rankMaintenance(env,monthDue+tick);expect(calls).toBe(5);expect(await settledMonths()).toHaveLength(2);
});

it('recovers the same way when an outage moved the score window of part of the month',async()=>{
 await cohortOfCards(60,Date.parse('2026-11-09T00:30:00+08:00'));
 await env.DB.prepare("INSERT INTO rank_settlements(zone,window,period,settled_at,receipt,snapshot) VALUES('clean','day','2026-11-09',1,'cd','{}'),('all','day','2026-11-09',1,'ad','{}'),('clean','week','2026-11-09',1,'cw','{}'),('all','week','2026-11-09',1,'aw','{}')").run();
 let slow=true;const spans=new Set<number>();
 rankTransport.heats=async(_env,windows)=>{windows.forEach(w=>spans.add((Date.parse(w.to)-Date.parse(w.from))/3600_000));if(windows.length>7||slow&&windows.some(w=>w.roleId==='c-100001'))throw new Error('timeout');return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:true}));};
 for(let run=0;run<24;run++)await rankMaintenance(env,monthDue+run*tick);
 expect([...spans].every(hours=>hours>720)).toBe(true);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_window_scores WHERE window='month'").first('n')).toBe(59);expect(await settledMonths()).toEqual([]);
 slow=false;await rankMaintenance(env,monthDue+24*tick);await rankMaintenance(env,monthDue+25*tick);
 expect(await settledMonths()).toHaveLength(2);
 const awards=await monthAwards();expect(awards).toHaveLength(20);expect(awards.filter(a=>a.rank===1).map(a=>a.card_id)).toEqual([100001,100001]);
});

it('scores the cards behind unfinished ones and asks about those once a run',async()=>{
 await cohortOfCards(100);let open=true,calls=0;
 const unfinished=(id:string)=>open&&Number(id.slice(2))<=100030;
 rankTransport.heats=async(_env,windows)=>{calls++;if(windows.length>1&&windows.some(w=>w.roleId==='c-100031'))throw new Error('timeout');return windows.map(w=>({...w,heat:heatOf(w.roleId),complete:!unfinished(w.roleId)}));};
 for(let run=0;run<20;run++)await rankMaintenance(env,monthDue+run*tick);
 expect(await env.DB.prepare("SELECT COUNT(*) n FROM rank_window_scores WHERE window='month'").first('n')).toBe(70);
 const before=calls;await rankMaintenance(env,monthDue+20*tick);expect(calls-before).toBe(1);
 open=false;for(let run=21;run<24;run++)await rankMaintenance(env,monthDue+run*tick);
 expect(await settledMonths()).toHaveLength(2);expect(await monthAwards()).toHaveLength(20);
});

it('counts a late month while an unknown first publication holds every board',async()=>{
 await cohortOfCards(3);
 await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES(200001,'unknown',11,'{}','{}',?,1,'approved','arkolink')").bind(monthDue-5*86_400_000).run();
 const heats=vi.fn<typeof rankTransport.heats>();rankTransport.heats=heats;
 await rankMaintenance(env,monthDue);
 expect(heats).not.toHaveBeenCalled();expect(await settledMonths()).toEqual([]);
 const metrics=await opsMetrics(env.DB);
 expect(metrics).toContain('hearthroom_rank_settlements_total{operation="month",outcome="overdue"} 1');
 expect(metrics).toContain('hearthroom_rank_settlements_total{operation="day",outcome="pending"} 1');
});
