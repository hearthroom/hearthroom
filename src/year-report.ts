import type { Context } from 'hono';
import { XMAS_2026 } from '../shared/xmas-2026';
import { harbor } from './community/pass';
import { badgeCollection } from './community/badges';
import { listed, isAdult } from './cards';
import { memberNsfw, type Member } from './members';
import { bumpOp } from './ops-metrics';
import { HttpError, pickLocale, type Env, type Localized } from './types';

/**
 * 2026 year report: Harbor's year summary (counts, dates, times, public work ids) joined with D1 for card
 * names, badges and the author's numbers. Only the member reads it. Work ids never leave the Worker; a card
 * that is not on the public board comes back without a name, and an adult card's name only for a member who
 * turned adult content on. The poster drops adult cards on the web side.
 */
type Ctx = Context<{ Bindings: Env }>;
export interface YearCard { name: string | null; turns: number; private: boolean; adult: boolean }
export interface YearReport {
  firstChatDay: string | null; turns: number; cards: number; topCards: YearCard[]; latestChatAt: string | null;
  checkinDays: number; longestCheckinStreak: number; badges: number; author: { published: number; turns: number } | null;
}
type Summary = Omit<YearReport, 'topCards' | 'badges' | 'author'> & { topCards: { workId: string; turns: number }[] };

const START = Date.parse(XMAS_2026.yearReport.start), END = Date.parse(XMAS_2026.yearReport.end);
/** Outside [start, end): 404 not_open before any Harbor call. */
export function requireYearReportOpen(now = Date.now()): void {
  if (now < START || now >= END) throw new HttpError(404, 'not_open');
}

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const day = (v: unknown) => v === null || typeof v === 'string';
function validSummary(b: Record<string, unknown> | null): Summary | null {
  if (!b || ![b.turns, b.cards, b.checkinDays, b.longestCheckinStreak].every(count) || !day(b.firstChatDay) || !day(b.latestChatAt) || !Array.isArray(b.topCards)) return null;
  const top = b.topCards as { workId?: unknown; turns?: unknown }[];
  if (!top.every(t => typeof t?.workId === 'string' && count(t.turns))) return null;
  return b as unknown as Summary;
}

/**
 * Work id → card: unhosted cards by their Harbor role, hosted ones through works. One row per match; the first wins.
 * CROSS JOIN keeps the ≤3 wanted ids as the outer loop, so each branch is a unique-index probe per id.
 */
const CARDS_OF_WORKS = `SELECT m.work_id, c.names, c.rating, (${listed(true, 'c')}) AS listed FROM (
  SELECT j.value AS work_id, c.id AS card_id FROM json_each(?2) j CROSS JOIN cards c ON c.provider=?1 AND c.source_role_id=j.value
  UNION ALL
  SELECT j.value, c.id FROM json_each(?2) j CROSS JOIN works w ON w.id=j.value CROSS JOIN cards c ON c.provider=w.source_provider AND c.source_role_id=w.source_role_id
) m CROSS JOIN cards c ON c.id=m.card_id`;

async function compose(c: Ctx, member: Member, s: Summary, lang: string): Promise<YearReport> {
  const db = c.env.DB;
  const [cards, published, author, nsfw, badges] = await Promise.all([
    s.topCards.length
      ? db.prepare(CARDS_OF_WORKS).bind(member.provider, JSON.stringify(s.topCards.map(t => t.workId))).all<{ work_id: string; names: string; rating: string | null; listed: number }>()
      : Promise.resolve({ results: [] }),
    db.prepare("SELECT COUNT(*) AS n FROM cards WHERE author_num_id=? AND provider=? AND status='approved'").bind(member.externalId, member.provider).first<number>('n'),
    db.prepare('SELECT author_turns FROM badge_qualifications WHERE member_id=?').bind(member.id).first<number>('author_turns'),
    memberNsfw(db, member.id),
    badgeCollection(c.env, member.id),
  ]);
  const byWork = new Map<string, { names: string; rating: string | null; listed: number }>();
  for (const r of cards.results) if (!byWork.has(r.work_id)) byWork.set(r.work_id, r);
  const topCards = s.topCards.map(({ workId, turns }): YearCard => {
    const row = byWork.get(workId);
    const adult = !!row && isAdult(row), open = !!row?.listed;
    const named = open && (!adult || nsfw.showNsfw);
    return { name: named ? pickLocale(JSON.parse(row!.names) as Localized, lang) : null, turns, private: !open, adult };
  });
  return {
    firstChatDay: s.firstChatDay, turns: s.turns, cards: s.cards, topCards, latestChatAt: s.latestChatAt,
    checkinDays: s.checkinDays, longestCheckinStreak: s.longestCheckinStreak,
    badges: badges.items.filter(b => b.state === 'earned').length,
    author: published ? { published, turns: author ?? 0 } : null,
  };
}

/** Composed reports live 5 minutes per member and language in this colo's cache (a reload does not ask Harbor again). */
export const yearReportCache = { name: 'year-report-v1' };
const CACHE_SECONDS = 300;

export async function yearReport(c: Ctx, member: Member): Promise<{ report: YearReport } | { report: null; unavailable: true }> {
  try {
    requireYearReportOpen();
  } catch (error) {
    await bumpOp(c.env.DB, 'campaign', 'year_report_open', 'not_open');
    throw error;
  }
  const lang = c.req.query('lang') ?? 'zh';
  const key = new Request(`https://year-report.internal/${encodeURIComponent(member.id)}/${encodeURIComponent(lang)}`);
  const cache = await caches.open(yearReportCache.name).catch(() => null);
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) {
    await bumpOp(c.env.DB, 'campaign', 'year_report_open', 'success');
    return hit.json();
  }
  try {
    const summary = validSummary(await harbor(c, `/open/v1/me/year-summary?year=${XMAS_2026.yearReport.year}`));
    if (!summary) {
      await bumpOp(c.env.DB, 'campaign', 'year_report_open', 'unavailable');
      return { report: null, unavailable: true };
    }
    const body = { report: await compose(c, member, summary, lang) };
    await cache?.put(key, new Response(JSON.stringify(body), { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } })).catch(() => {});
    await bumpOp(c.env.DB, 'campaign', 'year_report_open', 'success');
    return body;
  } catch (error) {
    await bumpOp(c.env.DB, 'campaign', 'year_report_open', error instanceof HttpError && error.status === 403 ? 'denied' : 'error');
    throw error;
  }
}
