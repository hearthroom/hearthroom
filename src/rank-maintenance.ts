import type {Env} from './types';
import type {RankWindow,RankZone} from '../shared/rank-honors';
import { DEFAULT_PROVIDER,openApiBaseOf,reviewEnabled} from './providers';
import {REVIEW_ERA_START} from './card-reward';
import {cardRewardTransport} from './card-reward-service';
import {cohortOf,getsNov20OutageScoreExtension,heatFormulaOf,nov20RankExtension,rankScoreWindow,RANK_DURATION,RANK_WINDOWS,RANK_OUTAGES,type ScoreExposureHistory} from './rank-settlement';
import {rankOutageExposureKey} from './rank-outage-exposure';
import {periodOf,rankSnapshot,settleRankSnapshot,supplementRankSnapshot,type AwardEntrant} from './rank-awards';
import {bumpOp} from './ops-metrics';
import {annualMaintenance,annualPaymentMaintenance} from './annual-honors';
import {xmasPickMaintenance} from './xmas-pick';
import {eventAwardPaymentMaintenance} from './event-award-payments';
type RequestWindow={roleId:string;from:string;to:string;formula?:'v2'};
type Payment={key:string;accountNo:number;amount:number;campaignRef:string;contentRef:string};
type EligibleRow={id:number;hosted:string;published_at:number;registered_at:number;talk_num:number;rating:string|null;author_num_id:number;member_id:string|null};
type CachedScore={card_id:number;from_at:number;to_at:number;heat:number;excluded:number};
export type PayoutReleaseResult={status:'settlement_incomplete'}|{status:'released'|'already_released';awardCount:number;totalAmount:number};
export const RANK_START=Date.parse('2026-09-24T00:00:00+08:00');
export const RANK_MONTH_START=Date.parse('2026-10-01T00:00:00+08:00');
export const RANK_PAYOUT_START=Date.parse('2026-10-17T00:00:00+08:00');
export const PRE_LAUNCH_SUPPLEMENT_KEY='pre-2026-10-17-v1';
/** A cohort still unsettled this long after its due time counts as overdue on every run. */
const SETTLE_GRACE_MS=6*3600_000;
export const RANK_CRON='23 16 * * *';
export const RANK_RETRY_CRON='* * * * *';
export const rankTransport={
 async heats(env:Env,windows:RequestWindow[]):Promise<((RequestWindow&{heat:number;complete:boolean})[]&{unavailable?:RequestWindow[]})>{
  const r=await fetch(`${openApiBaseOf(env)}/open/v1/role/heat/windows`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({windows}),signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw new Error('rank_heat_unavailable');const data=await r.json<{heat:unknown;unavailable?:RequestWindow[]}>();if(!Array.isArray(data.heat)||(data.unavailable!==undefined&&!Array.isArray(data.unavailable)))throw new Error('rank_heat_invalid');return Object.assign(data.heat,{unavailable:data.unavailable});
 },
 async pay(env:Env,token:string,input:Payment):Promise<{key:string;accountNo:number;amount:number}>{
  const r=await fetch(`${openApiBaseOf(env)}/open/v1/campaign-pools/leaderboard/payouts`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw new Error('rank_payment_pending');const result=await r.json<{key:string;accountNo:number;amount:number;poolKey?:string}>();if(result.poolKey!=='leaderboard')throw new Error('rank_payment_wrong_pool');return result;
 }
};
/** Stores fetched window scores; the extended Nov 20 day window appends its own conflict rule. */
const SCORE_INSERT=`INSERT OR IGNORE INTO rank_window_scores(card_id,window,from_at,to_at,heat,scored_at,excluded)
      SELECT json_extract(value,'$.id'),?,json_extract(value,'$.from'),json_extract(value,'$.to'),json_extract(value,'$.heat'),?,json_extract(value,'$.excluded') FROM json_each(?)`;
export type ScoreRequest={r:{id:number;published_at:number};to:number;expected:RequestWindow};
export type WindowScore={id:number;from:number;to:number;heat:number;excluded:0|1};
/** Cards per heat request. The Provider reads every receipt of each card inside one 5 s limit, so older cohorts ask for fewer. */
export const HEAT_BATCH:Record<RankWindow,number>={day:200,week:50,month:20};
/** Heat requests one maintenance run may send, and how long it may keep starting them. */
const HEAT_REQUESTS=10;
export const HEAT_RUN_MS=30_000;
export type HeatBudget={left:number;until?:number};
/** Where a cohort's scoring stands between runs: the request size that is working, the cards the Provider answered as
 * unfinished, and the cards that failed alone. Both lists are asked for after the rest, longest untried first. */
type HeatPlace={size:number;unfinished:number[];slow:number[]};
const heatPlaceKey=(window:RankWindow,period:string)=>`rank_fetch:${window}:${period}`;
/**
 * Fetches heat for windows that have no stored score and stores each answer before the next request. A window the
 * Provider did not finish stays missing and the caller must not rank without it; an unavailable window scores 0 and is
 * excluded. An answer without the requested formula (a Provider before heat v2) is not a score for that window.
 *
 * The first failed request ends the run, so a struggling Provider gets one per board and run. With `key` the next run
 * asks for half as many cards; a card that fails alone is asked for last, by itself, and never dropped or scored 0:
 * the slowest cards are the busiest ones, the likely winners.
 */
export async function fetchWindowScores(env:Env,window:RankWindow,now:number,missing:ScoreRequest[],budget:HeatBudget,onScore:(score:WindowScore)=>void,{key,store}:{key?:string;store?:(payload:string)=>Promise<unknown>}={}):Promise<void>{
 if(!missing.length)return;
 const same=(a:RequestWindow,e:RequestWindow)=>a.roleId===e.roleId&&Date.parse(a.from)===Date.parse(e.from)&&Date.parse(a.to)===Date.parse(e.to)&&a.formula===e.formula;
 const full=HEAT_BATCH[window];
 const saved=key?await env.DB.prepare('SELECT value FROM community_settings WHERE key=?').bind(key).first<string>('value'):null;
 const start:HeatPlace={size:full,unfinished:[],slow:[]};
 const {size,unfinished,slow}:HeatPlace=saved?JSON.parse(saved):start;
 const requests=new Map(missing.map(m=>[m.r.id,m]));
 const take=(ids:number[])=>ids.flatMap(id=>{const m=requests.get(id);requests.delete(id);return m?[m]:[];});
 const split=(cards:ScoreRequest[],by:number)=>Array.from({length:Math.ceil(cards.length/by)},(_,i)=>cards.slice(i*by,(i+1)*by));
 const late=take(slow),again=take(unfinished),untried=[...requests.values()];
 const chunks=[...split(untried,size).map(cards=>({cards,retry:false})),...split(again,size).map(cards=>({cards,retry:true})),...split(late,1).map(cards=>({cards,retry:false}))];
 const open=new Set<number>(),scored=new Set<number>();
 let failed:ScoreRequest[]|undefined,stalled=false;
 for(const {cards:chunk,retry}of chunks){
  // Still unfinished: one request per run is enough to notice when the Provider catches up.
  if(retry&&stalled)continue;
  if(budget.left<=0||Date.now()>=(budget.until??Infinity))break;
  budget.left--;
  let scores:Awaited<ReturnType<typeof rankTransport.heats>>;
  try{scores=await rankTransport.heats(env,chunk.map(c=>c.expected));}catch{failed=chunk;break;}
  const completed:WindowScore[]=[];
  for(const {r,to,expected}of chunk){
   const score=scores.find(s=>same(s,expected));
   if(!score&&scores.unavailable?.some(w=>same(w,expected)))completed.push({id:r.id,from:r.published_at,to,heat:0,excluded:1});
   else if(score?.complete===true&&Number.isSafeInteger(score.heat)&&score.heat>=0)completed.push({id:r.id,from:r.published_at,to,heat:score.heat,excluded:0});
   else open.add(r.id);
  }
  stalled||=completed.length<chunk.length;
  if(!completed.length)continue;
  const payload=JSON.stringify(completed);
  await (store?store(payload):env.DB.prepare(SCORE_INSERT).bind(window,now,payload).run());
  for(const score of completed){scored.add(score.id);onScore(score);}
 }
 if(!key)return;
 const alone=failed?.length===1?failed[0].r.id:undefined;
 const left=(cards:ScoreRequest[])=>cards.map(m=>m.r.id).filter(id=>!scored.has(id)&&!open.has(id)&&id!==alone);
 const place:HeatPlace={
  size:!failed?Math.min(full,size*2):alone===undefined?Math.ceil(failed.length/2):size,
  unfinished:[...left(again),...open],
  slow:alone===undefined?left(late):[...left(late),alone],
 };
 const value=JSON.stringify(place);
 if(value!==(saved??JSON.stringify(start)))await env.DB.prepare('INSERT INTO community_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key,value,now).run();
}
type PayableAward={id:string;account_no:number;amount:number;attempted_at:number|null};
/**
 * Pays one award table's pending rows through the leaderboard pool with the dedicated service bearer: claim with
 * backoff (one row, one attempt per tick), durable payment key, recipient and amount echoed back, paid only then.
 * `payable` narrows both the pick and the claim (rank holds).
 */
export async function payPendingAwards<R extends PayableAward>(env:Env,now:number,award:{table:'rank_awards'|'annual_awards';columns:string;payable?:string;order:string;limit:number;payment:(row:R)=>Pick<Payment,'key'|'campaignRef'|'contentRef'>}):Promise<void>{
 const {table,payable=''}=award;
 const rows=(await env.DB.prepare(`SELECT ${award.columns} FROM ${table} WHERE status='pending'${payable}
  AND (attempted_at IS NULL OR attempted_at+MIN(3600000,60000*(1<<MIN(MAX(attempts-1,0),6)))<=?) ORDER BY ${award.order} LIMIT ${award.limit}`).bind(now).all<R>()).results;
 if(!rows.length)return;
 let token:string;try{token=await cardRewardTransport.token(env)}catch{await bumpOp(env.DB,'rank_settlement','payout','pending');return;}
 for(const row of rows){
  const claim=await env.DB.prepare(`UPDATE ${table} SET attempts=attempts+1,attempted_at=? WHERE id=? AND status='pending'${payable} AND attempted_at IS ?`).bind(now,row.id,row.attempted_at).run();if(!claim.meta.changes)continue;
  try{
   const {key,campaignRef,contentRef}=award.payment(row);
   const paid=await rankTransport.pay(env,token,{key,accountNo:row.account_no,amount:row.amount,campaignRef,contentRef});
   if(paid.key!==key||paid.accountNo!==row.account_no||paid.amount!==row.amount)throw new Error('award_payment_mismatch');
   const saved=await env.DB.prepare(`UPDATE ${table} SET status='paid',paid_at=? WHERE id=? AND status='pending'`).bind(now,row.id).run();
   if(saved.meta.changes)await bumpOp(env.DB,'rank_settlement','payout','success');
  }catch{await bumpOp(env.DB,'rank_settlement','payout','pending');}
 }
}
/** Persist original first publication; re-review never updates an existing row. */
async function capturePublications(env:Env,now:number){
 const first="(SELECT MIN(COALESCE((SELECT x.original_decided_at FROM review_corrections x WHERE x.submission_id=s.id AND x.state='complete'),s.decided_at)) FROM review_submissions s WHERE s.card_id=c.id AND s.kind='first' AND (s.status='approved' OR EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id=s.id AND x.state='complete')))";
 const early=`(SELECT MIN(r.registered_at) FROM card_registrations r WHERE r.provider=c.provider AND r.source_role_id=c.source_role_id AND r.registered_at<${REVIEW_ERA_START})`;
 await env.DB.prepare(`INSERT OR IGNORE INTO rank_publications(card_id,published_at,captured_at)
 SELECT id,published_at,? FROM (SELECT c.id,CASE WHEN EXISTS (
  SELECT 1 FROM card_event_entries e WHERE e.provider=c.provider AND e.source_role_id=c.source_role_id AND e.state='entered'
 ) THEN c.registered_at ELSE COALESCE(MIN(${first},${early}),${first},${early},
  ${reviewEnabled(env)?'NULL':'c.registered_at'}) END AS published_at
 FROM cards c WHERE c.provider='${DEFAULT_PROVIDER}' AND c.status='approved'
  AND c.event_release_held=0
  AND NOT EXISTS(SELECT 1 FROM rank_publications p WHERE p.card_id=c.id)) WHERE published_at IS NOT NULL`).bind(now).run();
}
/** The community member who receives a Harbor account's honors: a normal, unfenced member linked by connection or identity. */
export const honorOwnerSql=(accountNo:string)=>`(SELECT m.id FROM members m WHERE m.id=COALESCE(
  (SELECT owner_member_id FROM member_connections WHERE provider='${DEFAULT_PROVIDER}' AND external_id=CAST(${accountNo} AS TEXT)),
  (SELECT member_id FROM member_identities WHERE provider='${DEFAULT_PROVIDER}' AND external_id=CAST(${accountNo} AS TEXT)))
  AND m.account_class='normal' AND NOT EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id))`;
/** Late community linking never changes payment ownership or an already assigned honor. */
async function linkUnassignedHonors(env:Env){
 const owner=honorOwnerSql('rank_awards.account_no');
 const linked=(await env.DB.prepare(`UPDATE rank_awards SET member_id=${owner} WHERE id IN
  (SELECT id FROM rank_awards WHERE member_id IS NULL AND ${owner} IS NOT NULL LIMIT 200) RETURNING member_id`).all<{member_id:string}>()).results;
 if(!linked.length)return;
 const members=JSON.stringify([...new Set(linked.map(r=>r.member_id))]);
 await env.DB.batch([
  env.DB.prepare(`INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at)
   SELECT member_id,'rank_'||zone||'_'||window||'_'||band,'rank-v1',MIN(awarded_at) FROM rank_awards
   WHERE member_id IN(SELECT value FROM json_each(?)) GROUP BY member_id,zone,window,band`).bind(members),
  env.DB.prepare('UPDATE members SET public_cache_revision=lower(hex(randomblob(16))) WHERE id IN(SELECT value FROM json_each(?))').bind(members),
 ]);
}
async function hasUnknownPublication(env:Env):Promise<boolean>{
 return !!await env.DB.prepare(`SELECT 1 FROM cards c LEFT JOIN rank_publications p ON p.card_id=c.id
  WHERE c.provider='${DEFAULT_PROVIDER}' AND c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0 AND c.registered_at>=? AND p.card_id IS NULL
  AND NOT EXISTS(SELECT 1 FROM work_copies cp WHERE cp.provider=c.provider AND cp.role_id=c.source_role_id)
  AND NOT EXISTS(SELECT 1 FROM members m WHERE m.id=COALESCE(
   (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
   (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)))
   AND (m.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id))) LIMIT 1`).bind(RANK_START).first();
}
type PublicationRange = [from: number, to: number];
type SettlementKey = {zone: RankZone; window: RankWindow; period: string};
const settlementKey = ({zone, window, period}: SettlementKey) => `${zone}:${window}:${period}`;
const RANK_ZONES = ['clean','all'] as const;
const RANK_IDENTITY_JOINS = `LEFT JOIN member_identities ai ON ai.provider=c.provider AND ai.external_id=CAST(c.author_num_id AS TEXT)
 LEFT JOIN member_connections ac ON ac.provider=c.provider AND ac.external_id=CAST(c.author_num_id AS TEXT)`;
const RANK_ELIGIBLE = `c.event_release_held=0 AND c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0 AND c.provider='${DEFAULT_PROVIDER}'
 AND NOT EXISTS(SELECT 1 FROM work_copies cp WHERE cp.provider=c.provider AND cp.role_id=c.source_role_id)
 AND NOT EXISTS(SELECT 1 FROM members m WHERE m.id=COALESCE(ac.owner_member_id,ai.member_id) AND (m.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)))`;

async function publicationCutoffs(env: Env, now: number) {
 const today = cohortOf(now, 'day').at;
 // Preserve the daily compensation marker from 24h before ordinary maturity.
 const cutoffs = {day: today, week: 0, month: 0};
 const boundary = (['week','month'] as const).map(window => {
  const threshold = today - RANK_DURATION[window];
  return {window, threshold, ...cohortOf(threshold, window)};
 });
 // The boundary cohort can only be due if it has no eligible publication
 // at or after the ordinary maturity threshold. All following cohorts wait.
 const checks = await env.DB.batch<{ blocked: number }>(boundary.map(({threshold, end}) =>
  env.DB.prepare(`SELECT EXISTS(SELECT 1 FROM rank_publications p INDEXED BY rank_publications_at
   CROSS JOIN cards c ON c.id=p.card_id ${RANK_IDENTITY_JOINS}
   WHERE p.published_at>=? AND p.published_at<? AND ${RANK_ELIGIBLE}) AS blocked`).bind(threshold,end)));
 for (const [index,{window, at, end}] of boundary.entries()) {
  cutoffs[window] = checks[index].results[0]?.blocked ? at : end;
 }
 return cutoffs;
}

/** Union the publication ranges still needed by any board. A missing receipt
 * can represent a late entrant, even in an old and otherwise settled month. */
function unfinishedPublicationRanges(settlements: SettlementKey[], settled: Set<string>, supplemented: Set<string>, cutoffs: Record<RankWindow,number>) {
 const ranges: PublicationRange[] = [];
 for (const window of RANK_WINDOWS) {
  let from = window === 'month' ? RANK_MONTH_START : RANK_START;
  const closed = settlements.filter(row => row.window === window && row.zone === 'clean' &&
   settled.has(settlementKey({...row, zone: 'all'}))).map(row => row.period).sort();
  for (const period of closed) {
   const at = Date.parse(`${period}T00:00:00+08:00`);
   if (at >= cutoffs[window]) break;
   const cohort = cohortOf(at, window);
   if (!Number.isFinite(at) || cohort.at !== at || cohort.end <= from) continue;
   // The only already-settled cohort that can still take work straddles the payout cutoff.
   if (window !== 'month' && at < RANK_PAYOUT_START && RANK_PAYOUT_START < cohort.end &&
       RANK_ZONES.some(zone => !supplemented.has(settlementKey({zone, window, period})))) continue;
   if (from < at) ranges.push([from, at]);
   from = cohort.end;
  }
  if (from < cutoffs[window]) ranges.push([from, cutoffs[window]]);
 }
 const merged: PublicationRange[] = [];
 for (const range of ranges.sort((a, b) => a[0] - b[0])) {
  const last = merged.at(-1);
  if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
  else merged.push(range);
 }
 return merged;
}

async function eligibleRankRows(env:Env, ranges?: PublicationRange[]):Promise<EligibleRow[]>{
 const source = ranges ? `json_each(?) span
 CROSS JOIN rank_publications p INDEXED BY rank_publications_at
   ON p.published_at>=json_extract(span.value,'$[0]') AND p.published_at<json_extract(span.value,'$[1]')
 CROSS JOIN cards c ON c.id=p.card_id` : 'cards c JOIN rank_publications p ON p.card_id=c.id';
 return (await env.DB.prepare(`SELECT c.id,COALESCE(c.approved_hosted_role_id,c.source_role_id) AS hosted,p.published_at,c.registered_at,c.talk_num,c.rating,
 c.author_num_id,COALESCE(ac.owner_member_id,ai.member_id) AS member_id
 FROM ${source}
 ${RANK_IDENTITY_JOINS}
 WHERE ${ranges ? '' : 'p.published_at>=? AND '}${RANK_ELIGIBLE} ORDER BY p.published_at,c.id`).bind(ranges ? JSON.stringify(ranges) : RANK_START)
 .all<EligibleRow>()).results;
}
async function readScoreExposureHistory(env: Env, now: number) {
 const clocks = new Map<string, number>();
 const adjustments = new Map<string, { at: number; duration: number }[]>();
 const newest = RANK_OUTAGES.filter(outage => !outage.legacyScoreOnly && outage.end <= now).at(-1);
 if (!newest) return { clocks, adjustments };
 const [clockRows, adjustmentRows] = await Promise.all([
  env.DB.prepare("SELECT key,updated_at FROM community_settings WHERE key IN (SELECT value FROM json_each(?))")
   .bind(JSON.stringify(RANK_OUTAGES.map(outage => rankOutageExposureKey(outage.id)))).all<{ key: string; updated_at: number }>(),
  env.DB.prepare(`SELECT c.id,mc.board,e.created_at,mc.milliseconds FROM moderation_compensation mc
   JOIN moderation_events e ON e.id=mc.event_id
   JOIN cards c ON c.provider=mc.provider AND c.source_role_id=mc.source_role_id
   WHERE e.created_at<?`).bind(newest.end).all<{ id: number; board: string; created_at: number; milliseconds: number }>(),
 ]);
 for (const outage of RANK_OUTAGES) {
  const row = clockRows.results.find(row => row.key === rankOutageExposureKey(outage.id));
  if (row) clocks.set(outage.id, row.updated_at);
 }
 for (const row of adjustmentRows.results) {
  const key = `${row.id}:${row.board}`;
  const list = adjustments.get(key) ?? [];
  list.push({ at: row.created_at, duration: row.milliseconds });
  adjustments.set(key, list);
 }
 return { clocks, adjustments };
}
export async function rankMaintenance(env:Env,now=Date.now(),heatBatchBudget=HEAT_REQUESTS):Promise<void>{
 await linkUnassignedHonors(env);
 const budget:HeatBudget={left:Math.max(1,Math.min(HEAT_REQUESTS,Math.trunc(heatBatchBudget))),until:Date.now()+HEAT_RUN_MS};
 await capturePublications(env,now);
 // Without the original date we cannot even know which cohort is incomplete.
 // Hold rather than silently dropping an otherwise eligible entrant; overdue boards are still counted below.
 const held=await hasUnknownPublication(env);
 const settlements=(await env.DB.prepare('SELECT zone,window,period FROM rank_settlements').all<SettlementKey>()).results;
 const settled=new Set(settlements.map(settlementKey));
 const supplemented=new Set((await env.DB.prepare('SELECT zone,window,period FROM rank_settlement_supplements WHERE supplement_key=?').bind(PRE_LAUNCH_SUPPLEMENT_KEY).all<SettlementKey>()).results.map(settlementKey));
 const cutoffs=await publicationCutoffs(env,now);
 const rows=await eligibleRankRows(env,unfinishedPublicationRanges(settlements,settled,supplemented,cutoffs));
 const attempts=new Map((await env.DB.prepare('SELECT window,period,attempted_at FROM rank_attempts').all<{window:string;period:string;attempted_at:number}>()).results.map(r=>[`${r.window}:${r.period}`,r.attempted_at]));
 const extension=nov20RankExtension(env.NOV_20_DAILY_RANK_EXTENSION_MINUTES);
 const history = await readScoreExposureHistory(env, now);
 const scoreWindow = (row: EligibleRow, window: typeof RANK_WINDOWS[number]) => {
  const exposure: ScoreExposureHistory = {
   registeredAt: row.registered_at,
   adjustments: history.adjustments.get(`${row.id}:${window}`) ?? [],
   clocks: history.clocks,
  };
  return rankScoreWindow(row.published_at, window, extension ?? 0, exposure);
 };
 const dueJobs:{window:typeof RANK_WINDOWS[number];period:string;entries:EligibleRow[];supplementZones:RankZone[]}[]=[];
 const overdue=new Set<RankWindow>();
 for(const window of RANK_WINDOWS){
  const start=window==='month'?RANK_MONTH_START:RANK_START;
  const groups=new Map<string,EligibleRow[]>();
  for(const row of rows){
   if(row.published_at<start||row.published_at>=cutoffs[window])continue;
   const period=periodOf(cohortOf(row.published_at,window).at);
   const group=groups.get(period);if(group)group.push(row);else groups.set(period,[row]);
  }
  for(const [period,entries]of groups){
   const unsettled=RANK_ZONES.filter(z=>!settled.has(`${z}:${window}:${period}`));
   const due = entries.reduce((latest, row) => Math.max(latest, scoreWindow(row, window).due), 0);
   if (now < due) {
    // Persist when compensation pushes a daily cohort past its ordinary settlement time.
    const ordinaryDue = entries.reduce((latest, row) => Math.max(latest, cohortOf(row.published_at, window).due), 0);
    if (window === 'day' && unsettled.length === 2 && due > ordinaryDue && now >= ordinaryDue - 86_400_000) {
     await env.DB.prepare(`INSERT INTO community_settings(key,value,updated_at)
       VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
       WHERE value<>excluded.value`).bind(`rank_outage_day_due:${period}`,String(due),now).run();
    }
    continue;
   }
   if(unsettled.length){
    if(now-due>SETTLE_GRACE_MS)overdue.add(window);
    if(extension===null&&entries.some(r=>getsNov20OutageScoreExtension(r.published_at,window))){
     await bumpOp(env.DB,'rank_settlement','day','error');
     continue;
    }
    dueJobs.push({window,period,entries,supplementZones:[]});continue;
   }
   if(window==='month'||held)continue;
   const preEntries=entries.filter(r=>r.published_at<RANK_PAYOUT_START);
   if(!preEntries.length||!entries.some(r=>r.published_at>=RANK_PAYOUT_START))continue;
   const supplementZones:RankZone[]=[];
   for(const zone of ['clean','all']as const){
    if(supplemented.has(`${zone}:${window}:${period}`))continue;
    const snap=await rankSnapshot(env,zone,window,period);
    const recorded=new Set([...(snap?.cards.map(c=>c.id)??[]),...(snap?.excludedCardIds??[])]);
    if(preEntries.some(r=>!recorded.has(r.id)))supplementZones.push(zone);
    else await env.DB.prepare('INSERT OR IGNORE INTO rank_settlement_supplements(supplement_key,zone,window,period,settled_at,receipt,snapshot) VALUES(?,?,?,?,?,?,?)').bind(PRE_LAUNCH_SUPPLEMENT_KEY,zone,window,period,now,'initial-complete',JSON.stringify({cards:snap?.cards??[],excludedCardIds:snap?.excludedCardIds??[],addedCardIds:[]})).run();
   }
   if(supplementZones.length)dueJobs.push({window,period,entries,supplementZones});
  }
 }
 for(const window of overdue)await bumpOp(env.DB,'rank_settlement',window,'overdue');
 if(held){await bumpOp(env.DB,'rank_settlement','day','pending');return;}
 // Longest untried first; among those picked the short boards go first, so a large month leaves them their requests.
 const picked=dueJobs.sort((a,b)=>(attempts.get(`${a.window}:${a.period}`)??0)-(attempts.get(`${b.window}:${b.period}`)??0)).slice(0,3)
  .sort((a,b)=>RANK_WINDOWS.indexOf(a.window)-RANK_WINDOWS.indexOf(b.window));
 for(const {window,period,entries,supplementZones}of picked){
   await env.DB.prepare('INSERT INTO rank_attempts(window,period,attempted_at) VALUES(?,?,?) ON CONFLICT(window,period) DO UPDATE SET attempted_at=excluded.attempted_at').bind(window,period,now).run();
   const windows=entries.map(r=>{
    const formula=heatFormulaOf(r.published_at,window);
    const {to,extended}=scoreWindow(r,window);
    const expected={roleId:r.hosted,from:new Date(r.published_at).toISOString(),to:new Date(to).toISOString(),...(formula?{formula}:{})};
    return {r,to,expected,extended};
   });
   const extended=windows.some(item=>item.extended);
   const scoreQuery=env.DB.prepare('SELECT card_id,from_at,to_at,heat,excluded FROM rank_window_scores WHERE window=? AND card_id IN(SELECT value FROM json_each(?))').bind(window,JSON.stringify(entries.map(r=>r.id)));
   const byCard=new Map(windows.map(item=>[item.r.id,item]));
   const scoresByCard=new Map<number,number>();
   const excluded=new Set<number>();
   const readScores=async()=>{
    const {results}=await scoreQuery.all<CachedScore>();
    scoresByCard.clear();
    excluded.clear();
    for(const cached of results){
     const expected=byCard.get(cached.card_id);
     if(!expected||cached.from_at!==expected.r.published_at||cached.to_at!==expected.to)continue;
     scoresByCard.set(cached.card_id,cached.heat);
     if(cached.excluded)excluded.add(cached.card_id);
    }
   };
   await readScores();
   const missing=windows.filter(({r})=>!scoresByCard.has(r.id));
   if(extended&&missing.length&&(['clean','all']as const).some(z=>settled.has(`${z}:${window}:${period}`))){
    // Preserve an existing snapshot and leave the other zone pending for reconciliation.
    await bumpOp(env.DB,'rank_settlement',window,'pending');continue;
   }
   try{
    await fetchWindowScores(env,window,now,missing,budget,s=>{scoresByCard.set(s.id,s.heat);if(s.excluded)excluded.add(s.id);},{key:heatPlaceKey(window,period),store:extended?payload=>env.DB.prepare(`${SCORE_INSERT} WHERE NOT EXISTS(SELECT 1 FROM rank_settlements WHERE window=? AND period=? AND zone IN ('clean','all'))
       ON CONFLICT(card_id,window) DO UPDATE SET from_at=excluded.from_at,to_at=excluded.to_at,heat=excluded.heat,scored_at=excluded.scored_at,excluded=excluded.excluded
       WHERE rank_window_scores.from_at<>excluded.from_at OR rank_window_scores.to_at<>excluded.to_at`).bind(window,now,payload,window,period).run():undefined});
    if(extended&&missing.length)await readScores();
   }catch{await bumpOp(env.DB,'rank_settlement',window,'pending');continue;}
   if(scoresByCard.size!==entries.length){await bumpOp(env.DB,'rank_settlement',window,'pending');continue;}
   const cards:AwardEntrant[]=entries.filter(r=>!excluded.has(r.id)).map(r=>({
    id:r.id,registeredAt:r.published_at,talkNum:r.talk_num,heat:scoresByCard.get(r.id)!,adult:r.rating==='R',memberId:r.member_id,accountNo:r.author_num_id,
    ...(window!=='month'&&r.published_at<RANK_PAYOUT_START?{payoutHold:true}:{}),
   }));
   if(supplementZones.length){
    for(const zone of supplementZones)await supplementRankSnapshot(env,{supplementKey:PRE_LAUNCH_SUPPLEMENT_KEY,entrantCutoff:RANK_PAYOUT_START,zone,window,period,now,cards,excludedCardIds:[...excluded]});
   }else{
    for(const zone of ['clean','all']as const)if(!settled.has(`${zone}:${window}:${period}`))await settleRankSnapshot(env,{zone,window,period,now,cards,excludedCardIds:[...excluded]});
   }
   await env.DB.prepare('DELETE FROM community_settings WHERE key=?').bind(heatPlaceKey(window,period)).run();
 }
 // By annual maturity on Feb 1, the prior year's last publications are past
 // their ordinary maturity on every board. Any unsettled ones were read above.
 await annualMaintenance(env,now,rows);
 await xmasPickMaintenance(env,now);
}
/**
 * Pre-reserved idempotent one-time step to release held pre-10/17 rank payouts once owner-approved.
 * Not executed unless RANK_PRE_LAUNCH_PAYOUTS_ENABLED === 'true' or invoked explicitly.
 */
export async function releaseHeldRankPayouts(env:Env,now=Date.now(),releaseKey=PRE_LAUNCH_SUPPLEMENT_KEY):Promise<PayoutReleaseResult>{
 const existing=await env.DB.prepare('SELECT award_count,total_amount FROM rank_payout_releases WHERE release_key=?').bind(releaseKey).first<{award_count:number;total_amount:number}>();
 if(existing)return {status:'already_released',awardCount:existing.award_count,totalAmount:existing.total_amount};
 await capturePublications(env,now);
 if(await hasUnknownPublication(env))return {status:'settlement_incomplete'};
 const rows=await eligibleRankRows(env);
 const preRows=rows.filter(r=>r.published_at<RANK_PAYOUT_START);
 const settled=new Set((await env.DB.prepare('SELECT zone,window,period FROM rank_settlements').all<{zone:string;window:string;period:string}>()).results.map(r=>`${r.zone}:${r.window}:${r.period}`));
 const supplemented=new Set((await env.DB.prepare('SELECT zone,window,period FROM rank_settlement_supplements WHERE supplement_key=?').bind(releaseKey).all<{zone:string;window:string;period:string}>()).results.map(r=>`${r.zone}:${r.window}:${r.period}`));
 for(const window of ['day','week']as const){
  const periods=new Set(preRows.map(r=>periodOf(cohortOf(r.published_at,window).at)));
  for(const period of periods){
   for(const zone of ['clean','all']as const){
    if(!settled.has(`${zone}:${window}:${period}`))return {status:'settlement_incomplete'};
    const hasPost=rows.some(r=>r.published_at>=RANK_PAYOUT_START&&periodOf(cohortOf(r.published_at,window).at)===period);
    if(hasPost&&!supplemented.has(`${zone}:${window}:${period}`)){
     const snap=await rankSnapshot(env,zone,window,period);
     const recorded=new Set([...(snap?.cards.map(c=>c.id)??[]),...(snap?.excludedCardIds??[])]);
     if(preRows.some(r=>periodOf(cohortOf(r.published_at,window).at)===period&&!recorded.has(r.id)))return {status:'settlement_incomplete'};
    }
   }
  }
 }
 const receipt=crypto.randomUUID();
 const [saved]=await env.DB.batch([
  env.DB.prepare("INSERT OR IGNORE INTO rank_payout_releases(release_key,released_at,award_count,total_amount,receipt) SELECT ?,?,COUNT(*),COALESCE(SUM(amount),0),? FROM rank_awards WHERE status='pending' AND payout_hold=1").bind(releaseKey,now,receipt),
  env.DB.prepare("UPDATE rank_awards SET payout_hold=0 WHERE status='pending' AND payout_hold=1 AND EXISTS(SELECT 1 FROM rank_payout_releases WHERE release_key=? AND receipt=?)").bind(releaseKey,receipt),
 ]);
 const recorded=await env.DB.prepare('SELECT award_count,total_amount,receipt FROM rank_payout_releases WHERE release_key=?').bind(releaseKey).first<{award_count:number;total_amount:number;receipt:string}>();
 if(!recorded)throw new Error('rank_payout_release_missing');
 return {status:saved.meta.changes&&recorded.receipt===receipt?'released':'already_released',awardCount:recorded.award_count,totalAmount:recorded.total_amount};
}
export async function rankPaymentMaintenance(env:Env,now=Date.now()):Promise<void>{
 if(env.RANK_PRE_LAUNCH_PAYOUTS_ENABLED==='true')await releaseHeldRankPayouts(env,now);
 await annualPaymentMaintenance(env,now);
 await eventAwardPaymentMaintenance(env,now);
 await payPendingAwards<{id:string;account_no:number;amount:number;card_id:number;zone:string;window:string;period:string;attempted_at:number|null}>(env,now,{
  table:'rank_awards',columns:'id,account_no,amount,card_id,zone,window,period,attempted_at',payable:' AND payout_hold=0',order:'attempted_at IS NOT NULL,attempted_at,awarded_at,id',limit:5,
  payment:row=>({key:row.id,campaignRef:`rank:${row.zone}:${row.window}:${row.period}`,contentRef:String(row.card_id)}),
 });
}
