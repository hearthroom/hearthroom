import configuredRankOutages from '../config/rank-outages.json';
import type {RankWindow,RankZone,RankBand} from '../shared/rank-honors';
export const RANK_WINDOWS:RankWindow[]=['day','week','month'];
export const RANK_DURATION:Record<RankWindow,number>={day:86400000,week:7*86400000,month:30*86400000};
export const RANK_REWARDS:Record<RankWindow,Record<RankBand,number>>={day:{1:5000,3:2500,10:1000},week:{1:50000,3:25000,10:10000},month:{1:100000,3:50000,10:20000}};
const TAIPEI=8*3600000;
export const NOV_20_DAILY_COHORT_START = Date.parse('2026-11-20T00:00:00+08:00');
export const NOV_20_OUTAGE_START = Date.parse('2026-11-20T21:20:00+08:00');
export const NOV_20_OUTAGE_BOARD_SINCE = NOV_20_OUTAGE_START - RANK_DURATION.day;
/** Worker f5e1464d cutover for the Nov 20 outage compensation; Nov 20 cards expired before this never got live exposure. */
export const NOV_20_COMPENSATION_DEPLOYED_AT = Date.parse('2026-11-21T12:27:09+08:00');

/** Invalid configuration is distinct from a deliberately disabled extension. */
export function nov20RankExtension(value: string | undefined): number | null {
  if (value === undefined || value === '0') return 0;
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const minutes = Number(value);
  const milliseconds = minutes * 60_000;
  // Keep the November compensation within its original 30-day request limit.
  return minutes % 5 === 0 && milliseconds <= RANK_DURATION.month - RANK_DURATION.day
    ? milliseconds : null;
}

/** Nov 19 had already paid out, so its affected cards receive exposure only. */
export function getsNov20OutageScoreExtension(publishedAt: number, window: RankWindow): boolean {
  return window === 'day' && publishedAt >= NOV_20_DAILY_COHORT_START && publishedAt <= NOV_20_OUTAGE_START;
}
export interface RankOutage {
  id: string;
  start: number;
  end: number;
  duration: number;
  legacyScoreOnly: boolean;
}

const outageIDs = new Set<string>();
export const RANK_OUTAGES = configuredRankOutages.map(({ id, start, end, hours, legacyScoreOnly }, index): RankOutage => {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!/^[a-z0-9_-]+$/.test(id) || outageIDs.has(id) || !Number.isFinite(from) || !(to > from) ||
      !Number.isInteger(hours) || hours <= 0 || hours > 24 * 30 ||
      (index > 0 && from < Date.parse(configuredRankOutages[index - 1].start))) {
    throw new Error("Invalid rank outage configuration");
  }
  outageIDs.add(id);
  return { id, start: from, end: to, duration: hours * 3_600_000, legacyScoreOnly: legacyScoreOnly === true };
});

/** Heat v2 scores every period not yet settled when v2 shipped (Taipei): day 11-19, the week of 11-16 and November onward; settled periods keep their v1 scores. */
export const RANK_HEAT_V2_FROM:Record<RankWindow,number>={day:Date.parse('2026-11-19T00:00:00+08:00'),week:Date.parse('2026-11-16T00:00:00+08:00'),month:Date.parse('2026-11-01T00:00:00+08:00')};
/** The heat formula a card's window is scored with: decided by its cohort, so one period never mixes formulas. */
export function heatFormulaOf(publishedAt:number,window:RankWindow):'v2'|undefined{return cohortOf(publishedAt,window).at>=RANK_HEAT_V2_FROM[window]?'v2':undefined}
/** Calendar membership is Taipei-based; each card's scoring interval has fixed duration. */
export function cohortOf(at:number,window:RankWindow) {
 const d=new Date(at+TAIPEI);d.setUTCHours(0,0,0,0);
 if(window==='week')d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
 if(window==='month')d.setUTCDate(1);
 const start=d.getTime()-TAIPEI;
 if(window==='month')d.setUTCMonth(d.getUTCMonth()+1);else d.setUTCDate(d.getUTCDate()+(window==='week'?7:1));
 const end=d.getTime()-TAIPEI;
 const maturityDay=new Date(at+RANK_DURATION[window]+TAIPEI);maturityDay.setUTCHours(0,0,0,0);maturityDay.setUTCDate(maturityDay.getUTCDate()+1);
 return {at:start,end,due:maturityDay.getTime()-TAIPEI};
}
export interface ScoreExposureHistory {
  registeredAt: number;
  adjustments: readonly { at: number; duration: number }[];
  clocks: ReadonlyMap<string, number>;
}

export function rankScoreWindow(publishedAt: number, window: RankWindow, nov20Extension: number, exposure?: ScoreExposureHistory) {
  const cohort = cohortOf(publishedAt, window);
  const duration = RANK_DURATION[window];
  const base = publishedAt + duration;
  let to = base + (getsNov20OutageScoreExtension(publishedAt, window) ? nov20Extension : 0);
  let restored: { start: number; end: number } | undefined;
  for (const outage of RANK_OUTAGES) {
    const scoreActive = publishedAt < outage.end && to > outage.start;
    const adjustment = exposure?.adjustments.reduce((total, item) => total + (item.at < outage.end ? item.duration : 0), 0) ?? 0;
    const registeredAt = exposure?.registeredAt ?? publishedAt;
    const earlyExposure = exposure !== undefined && registeredAt < outage.end && registeredAt + duration + adjustment > outage.start &&
      (!outage.legacyScoreOnly || adjustment > 0);
    const restoredExposure = restored && restored.start < outage.end && restored.end > outage.start;
    const publicActive = earlyExposure || restoredExposure;
    if (scoreActive || (!outage.legacyScoreOnly && publicActive)) to += outage.duration;
    const activated = exposure?.clocks.get(outage.id);
    if (activated !== undefined && (scoreActive || publicActive)) {
      restored = {
        start: restored && activated <= restored.end ? Math.min(activated, restored.start) : activated,
        end: Math.max(Math.min(registeredAt, outage.end) + duration + adjustment, restored?.end ?? 0, activated) + outage.duration,
      };
    }
  }
  return { to, due: Math.max(cohort.due, to), extended: to > base };
}
export interface RankEntrant {id:number;heat:number;talkNum:number;registeredAt:number;adult:boolean}
/** Boards award only 1st when fewer than 10 cards have heat; a caller with its own table passes `top`. */
export function rankCohort<T extends RankEntrant>(cards:T[],zone:RankZone,top?:number):(T&{rank:number;band:RankBand})[] {
 const entrants=cards.filter(c=>c.heat>0&&(zone==='all'||!c.adult));
 const limit=top??(entrants.length<10?1:10);
 return entrants.filter(c=>c.heat>0).sort((a,b)=>b.heat-a.heat||b.talkNum-a.talkNum||b.registeredAt-a.registeredAt||b.id-a.id)
  .slice(0,limit).map((c,i)=>({...c,rank:i+1,band:i===0?1:i<3?3:10}));
}
