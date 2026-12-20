import type {Env} from './types';
import {XMAS_2026,xmas2026Mode} from '../shared/xmas-2026';
import {hasLockedDiscoveryTag,isAdultTagName} from '../shared/tag-catalog';
import {heatFormulaOf,rankCohort} from './rank-settlement';
import type {AwardEntrant} from './rank-awards';
import {fetchWindowScores,honorOwnerSql,payPendingAwards} from './rank-maintenance';
import {decorateCardRows,listCardRowsByIds,listed,NOT_A_COPY,toDiscoveryCard} from './cards';
import {DEFAULT_PROVIDER} from './providers';
import {snapshot} from './snapshot-cache';
import {bumpOp} from './ops-metrics';

/**
 * Christmas pick: one cohort of registered entries first published inside the event window, ranked once at the settle date by
 * heat over the days after publication (the week board's window, so its score cache is shared both ways). Credits
 * come out of the event's default pool (the event budget, not the leaderboard pool) with the award id as the payment key;
 * badge and looks follow the awards table.
 * Adult cards rank and get paid like any other; only the homepage slot leaves them out.
 */
const PICK=XMAS_2026.pick,EVENT=XMAS_2026.pass;
/** Homepage showcase is withdrawn until the owner settles how the pick is presented; ranking and payment still run. */
export const PICK_SHOWCASE_HIDDEN=true;
/** Ranking and award settlement are paused (owner 2026-12-20) until the pick rules are decided again; nothing is scored or paid. */
export const PICK_SETTLE_PAUSED=true;
export const PICK_AT={start:Date.parse(PICK.publish.start),end:Date.parse(PICK.publish.end),settle:Date.parse(PICK.settle),showcaseEnd:Date.parse(PICK.showcaseEnd)};
const XMAS_ENTRY=`EXISTS(SELECT 1 FROM card_event_entries e WHERE e.event_id='${PICK.eventId}'
 AND e.provider=c.provider AND e.source_role_id=c.source_role_id AND e.state='entered' AND e.group_no=1)`;
const HEAT_MS=PICK.heatDays*86400000;
const BADGE='event_xmas_2026_pick',SOURCE='xmas_pick',LOOKS=['frame_xmas_crystal_a','tag_xmas_pick'];
/** Heat requests of 200 cards per run; scores persist, so a later run resumes where this one stopped. */
const HEAT_BATCHES=3;
/** The brief's table pays every ranked entrant with heat up to the last band, however few entrants there are. */
const TOP=Math.max(...Object.keys(PICK.rewards).map(Number));
export type PickRow={id:number;hosted:string;published_at:number;talk_num:number;rating:string|null;author_num_id:number;member_id:string|null};

/** Idempotent: derived from the awards, so they also reach a winner who links a community account later. */
const grants=(db:D1Database)=>[
 db.prepare(`INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at)
  SELECT member_id,?,?,MIN(awarded_at) FROM event_pick_awards WHERE event=? AND member_id IS NOT NULL GROUP BY member_id`).bind(BADGE,SOURCE,EVENT),
 db.prepare(`INSERT OR IGNORE INTO member_cosmetics(member_id,item_key,source,granted_at)
  SELECT a.member_id,k.value,?,MIN(a.awarded_at) FROM event_pick_awards a,json_each(?) k WHERE a.event=? AND a.member_id IS NOT NULL GROUP BY a.member_id,k.value`).bind(SOURCE,JSON.stringify(LOOKS),EVENT),
];

/** Runs inside rank maintenance; load reads the eligible publications of the pick window only once it is due. Settles only while XMAS2026 is on and the settle date has come. */
export async function xmasPickMaintenance(env:Env,now:number,load:()=>Promise<PickRow[]>):Promise<void>{
 if(PICK_SETTLE_PAUSED||now<PICK_AT.settle)return;
 const db=env.DB;
 const settled=await db.prepare('SELECT 1 FROM event_pick_settlements WHERE event=?').bind(EVENT).first();
 // Due but the switch is not on: say so instead of skipping silently (the cohort waits until it is).
 if(xmas2026Mode(env.XMAS2026)!=='on'){if(!settled)await bumpOp(db,'rank_settlement','pick','held');return;}
 if(settled){
  const owner=honorOwnerSql('event_pick_awards.account_no');
  const linked=await db.prepare(`UPDATE event_pick_awards SET member_id=${owner} WHERE event=? AND member_id IS NULL AND ${owner} IS NOT NULL`).bind(EVENT).run();
  if(linked.meta.changes)await db.batch(grants(db));
  return;
 }
 const roster=await db.prepare(`SELECT c.id FROM cards c WHERE c.id IN (SELECT card_id FROM rank_publications WHERE published_at>=? AND published_at<?)
  AND ${XMAS_ENTRY}`).bind(PICK_AT.start,PICK_AT.end).all<{id:number}>();
 const entered=new Set(roster.results.map(r=>r.id));
 const entries=(await load()).filter(r=>entered.has(r.id)&&r.published_at>=PICK_AT.start&&r.published_at<PICK_AT.end);
 const windows=new Map(entries.map(r=>{
  const formula=heatFormulaOf(r.published_at,'week');
  return [r.id,{r,to:r.published_at+HEAT_MS,expected:{roleId:r.hosted,from:new Date(r.published_at).toISOString(),to:new Date(r.published_at+HEAT_MS).toISOString(),...(formula?{formula}:{})}}];
 }));
 const scores=new Map<number,{heat:number;excluded:boolean}>();
 const cached=await db.prepare("SELECT card_id,from_at,to_at,heat,excluded FROM rank_window_scores WHERE window='week' AND card_id IN(SELECT value FROM json_each(?))")
  .bind(JSON.stringify([...windows.keys()])).all<{card_id:number;from_at:number;to_at:number;heat:number;excluded:number}>();
 for(const s of cached.results){const w=windows.get(s.card_id);if(w&&s.from_at===w.r.published_at&&s.to_at===w.to)scores.set(s.card_id,{heat:s.heat,excluded:!!s.excluded});}
 const missing=[...windows.values()].filter(w=>!scores.has(w.r.id));
 try{await fetchWindowScores(env,'week',now,missing,{left:HEAT_BATCHES},s=>scores.set(s.id,{heat:s.heat,excluded:!!s.excluded}));}
 catch{await bumpOp(db,'rank_settlement','pick','pending');return;}
 if(scores.size!==entries.length){await bumpOp(db,'rank_settlement','pick','pending');return;}
 const cards:AwardEntrant[]=entries.filter(r=>!scores.get(r.id)!.excluded).map(r=>({id:r.id,registeredAt:r.published_at,talkNum:r.talk_num,heat:scores.get(r.id)!.heat,adult:r.rating==='R',memberId:r.member_id,accountNo:r.author_num_id}));
 const receipt=crypto.randomUUID();
 const writes=[db.prepare('INSERT OR IGNORE INTO event_pick_settlements(event,settled_at,receipt,snapshot) VALUES(?,?,?,?)').bind(EVENT,now,receipt,JSON.stringify({cards,excludedCardIds:entries.filter(r=>scores.get(r.id)!.excluded).map(r=>r.id)}))];
 for(const c of rankCohort(cards,'all',TOP))writes.push(db.prepare(`INSERT OR IGNORE INTO event_pick_awards(id,event,card_id,rank,member_id,account_no,amount,awarded_at)
  SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM event_pick_settlements WHERE event=? AND receipt=?)`)
  .bind(`pick-${EVENT}-${c.id}`,EVENT,c.id,c.rank,c.memberId,c.accountNo,PICK.rewards[c.band],now,EVENT,receipt));
 const [saved]=await db.batch([...writes,...grants(db)]);
 if(saved.meta.changes)await bumpOp(db,'rank_settlement','pick','success');
}

/**
 * Same backoff and key discipline as the rank boards (a retry after a lost response pays once), but from the default
 * pool. The award id `pick-xmas2026-<card>` is already namespaced: Harbor keys allow only [A-Za-z0-9_-], and the
 * other default-pool payers use UUIDs (card rewards, campaign payouts) or `badge-<id>`.
 */
export async function xmasPickPaymentMaintenance(env:Env,now:number):Promise<void>{
 if(PICK_SETTLE_PAUSED)return;
 await payPendingAwards<{id:string;event:string;card_id:number;account_no:number;amount:number;attempted_at:number|null}>(env,now,{
  table:'event_pick_awards',pool:'default',columns:'id,event,card_id,account_no,amount,attempted_at',order:'attempted_at IS NOT NULL,attempted_at,id',limit:5,
  payment:row=>({key:row.id,campaignRef:`pick:${row.event}`,contentRef:String(row.card_id)}),
 });
}

type Standings={phase:'live'|'final';items:{rank:number;id:string;adult:boolean}[]};
export const PUBLIC_CARD=`${listed(true)} AND ${NOT_A_COPY('c')} AND c.provider='${DEFAULT_PROVIDER}'`;
/** Before settlement: current heat among this cohort (top 10 by the board's order). After: the awarded ranks. Both only cards on the board now. */
async function standings(db:D1Database):Promise<Standings>{
 type Row={rank:number;id:string;adult:number};
 if(await db.prepare('SELECT 1 FROM event_pick_settlements WHERE event=?').bind(EVENT).first()){
  const {results}=await db.prepare(`SELECT a.rank,CAST(c.id AS TEXT) AS id,c.rating IS 'R' AS adult FROM event_pick_awards a JOIN cards c ON c.id=a.card_id
   WHERE a.event=? AND ${XMAS_ENTRY} AND ${PUBLIC_CARD} ORDER BY a.rank`).bind(EVENT).all<Row>();
  return {phase:'final',items:results.map(r=>({rank:r.rank,id:r.id,adult:!!r.adult}))};
 }
 // CROSS JOIN keeps the publication range index as the outer loop (one cohort, about a thousand rows), not a scan of every card.
 const {results}=await db.prepare(`SELECT CAST(c.id AS TEXT) AS id,c.rating IS 'R' AS adult FROM rank_publications p CROSS JOIN cards c ON c.id=p.card_id
  WHERE p.published_at>=? AND p.published_at<? AND c.heat>0 AND ${XMAS_ENTRY} AND ${PUBLIC_CARD}
  ORDER BY c.heat DESC,c.talk_num DESC,p.published_at DESC,c.id DESC LIMIT 10`).bind(PICK_AT.start,PICK_AT.end).all<Omit<Row,'rank'>>();
 return {phase:'live',items:results.map((r,i)=>({rank:i+1,id:r.id,adult:!!r.adult}))};
}

/**
 * Homepage slot: one aggregate for everyone, keyed by the board visibility revision (a hidden or blocked card drops
 * out at once) and cached 10 minutes at the edge and in KV. Adult cards keep their rank but are never shown.
 */
export async function pickShowcase(env:Env,revision:number,lang:string,ctx:Pick<ExecutionContext,'waitUntil'>,unlockedTags:readonly string[]){
 const {value:ranked}=await snapshot(env,['xmas2026-pick-v2',revision],600,()=>standings(env.DB),ctx);
 const shown=ranked.items.filter(i=>!i.adult);
 const {value:cards}=await snapshot(env,['xmas2026-pick-cards-v2',revision,lang,shown.map(i=>i.id)],600,async()=>{
  const rows=await decorateCardRows(env.DB,await listCardRowsByIds(env.DB,shown.map(i=>i.id)));
  return rows.map(r=>toDiscoveryCard(r,lang));
 },ctx);
 const byId=new Map(cards.filter(c=>!hasLockedDiscoveryTag(c.tags,unlockedTags))
  .map(c=>[c.id,{...c,tags:c.tags.filter(t=>!isAdultTagName(t))}]));
 return {phase:ranked.phase,items:shown.flatMap(i=>{const card=byId.get(i.id);return card?[{rank:i.rank,card}]:[];})};
}
