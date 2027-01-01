import type {Env} from './types';
import {XMAS_2026,xmas2026Mode} from '../shared/xmas-2026';
import {awardEligible,awardGrants,type AwardCandidate} from './event-awards';
import {heatFormulaOf} from './rank-settlement';
import {fetchWindowScores,HEAT_BATCH,HEAT_RUN_MS,honorOwnerSql} from './rank-maintenance';
import {bumpOp} from './ops-metrics';

/**
 * Christmas pick settlement: at the settle date it scores the registered entries first published inside the event window
 * (heat over the days after publication, the week board's window) and stores one snapshot. Nothing is ranked in public or
 * paid here: staff review and release the list first (event-awards.ts). Adult cards rank and get paid like any other.
 */
const PICK=XMAS_2026.pick,EVENT=PICK.eventId;
export const PICK_AT={start:Date.parse(PICK.publish.start),end:Date.parse(PICK.publish.end),settle:Date.parse(PICK.settle)};
const HEAT_MS=PICK.heatDays*86400000;
/** Scores persist, so a later run resumes where this one stopped. A recalculation keeps nothing: one call must cover every entry. */
const RUN_CARDS=600,FRESH_CARDS=2000;
type Entry={id:number;hosted:string;published_at:number;talk_num:number;author_num_id:number};

const entries=async(db:D1Database)=>(await db.prepare(`SELECT c.id,COALESCE(c.approved_hosted_role_id,c.source_role_id) AS hosted,p.published_at,c.talk_num,c.author_num_id
  FROM rank_publications p INDEXED BY rank_publications_at CROSS JOIN cards c ON c.id=p.card_id
  WHERE p.published_at>=? AND p.published_at<? AND ${awardEligible(EVENT)} ORDER BY p.published_at,c.id`).bind(PICK_AT.start,PICK_AT.end).all<Entry>()).results;

/**
 * Every eligible entry with its heat; throws when any score is missing. `fresh` asks the provider again for all of them and
 * leaves the shared score cache alone, so a staff recalculation never changes what the week board settled with.
 */
export async function pickCandidates(env:Env,now:number,fresh=false):Promise<AwardCandidate[]>{
 const db=env.DB,cards=await entries(db);
 const windows=new Map(cards.map(r=>{
  const formula=heatFormulaOf(r.published_at,'week'),to=r.published_at+HEAT_MS;
  return [r.id,{r,to,expected:{roleId:r.hosted,from:new Date(r.published_at).toISOString(),to:new Date(to).toISOString(),...(formula?{formula}:{})}}];
 }));
 const scores=new Map<number,{heat:number;excluded:boolean}>();
 if(!fresh){
  const cached=await db.prepare("SELECT card_id,from_at,to_at,heat,excluded FROM rank_window_scores WHERE window='week' AND card_id IN(SELECT value FROM json_each(?))")
   .bind(JSON.stringify([...windows.keys()])).all<{card_id:number;from_at:number;to_at:number;heat:number;excluded:number}>();
  for(const s of cached.results){const w=windows.get(s.card_id);if(w&&s.from_at===w.r.published_at&&s.to_at===w.to)scores.set(s.card_id,{heat:s.heat,excluded:!!s.excluded});}
 }
 const missing=[...windows.values()].filter(w=>!scores.has(w.r.id));
 await fetchWindowScores(env,'week',now,missing,fresh?{left:FRESH_CARDS/HEAT_BATCH.week}:{left:RUN_CARDS/HEAT_BATCH.week,until:Date.now()+HEAT_RUN_MS},s=>scores.set(s.id,{heat:s.heat,excluded:!!s.excluded}),fresh?{store:async()=>undefined}:{key:`rank_fetch:pick:${EVENT}`});
 if(scores.size!==cards.length)throw new Error('rank_incomplete');
 return cards.map(r=>{
  const s=scores.get(r.id)!;
  return {id:r.id,heat:s.heat,talkNum:r.talk_num,registeredAt:r.published_at,accountNo:r.author_num_id,...(s.excluded?{unscored:true as const}:{})};
 });
}

/** Runs inside rank maintenance. Settles only while XMAS2026 is on and the settle date has come. */
export async function xmasPickMaintenance(env:Env,now:number):Promise<void>{
 if(now<PICK_AT.settle)return;
 const db=env.DB;
 if(await db.prepare('SELECT 1 FROM event_award_lists WHERE event=? LIMIT 1').bind(EVENT).first()){
  // Winners who link a community account after the release still get the badge and looks.
  const owner=honorOwnerSql('event_pick_awards.account_no');
  const linked=await db.prepare(`UPDATE event_pick_awards SET member_id=${owner} WHERE event=? AND member_id IS NULL AND ${owner} IS NOT NULL`).bind(EVENT).run();
  if(linked.meta.changes)await db.batch(awardGrants(db,EVENT));
  return;
 }
 // Due but the switch is not on: say so instead of skipping silently (the cohort waits until it is).
 if(xmas2026Mode(env.XMAS2026)!=='on'){await bumpOp(db,'rank_settlement','pick','held');return;}
 let cards:AwardCandidate[];
 try{cards=await pickCandidates(env,now);}catch{await bumpOp(db,'rank_settlement','pick','pending');return;}
 const saved=await db.prepare('INSERT OR IGNORE INTO event_award_lists(event,revision,snapshot,created_at) VALUES(?,1,?,?)').bind(EVENT,JSON.stringify(cards),now).run();
 await db.prepare('DELETE FROM community_settings WHERE key=?').bind(`rank_fetch:pick:${EVENT}`).run();
 if(saved.meta.changes)await bumpOp(db,'rank_settlement','pick','list_pending_review');
}
