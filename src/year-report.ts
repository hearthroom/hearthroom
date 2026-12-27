import type { Context } from 'hono';
import { XMAS_2026 } from '../shared/xmas-2026';
import { harbor, previewStatus } from './community/pass';
import { listed, isAdult } from './cards';
import { effectiveCover } from './cover-sensitive';
import { YEAR_TITLES, type YearTitle } from '../shared/year-titles';
import { memberNsfw, type Member } from './members';
import { bumpOp } from './ops-metrics';
import { holderCounts } from './community/badges';
import { badgeRarity, BADGE_RARITIES, type BadgeRarity } from '../shared/badge-rarity';
import { badgeText } from '../shared/community-badges';
import { HttpError, pickLocale, type Env, type Localized } from './types';

/**
 * 2026 year report: Harbor's year summary (counts, dates, times, public work ids) joined with D1 for card
 * names, badges and the author's numbers. Only the member reads it. Work ids never leave the Worker; a card
 * that is not on the public board comes back without a name, and an adult card's name only for a member who
 * turned adult content on. A cover goes with the name, and not when the author or a reviewer marked it sensitive.
 * The poster drops adult cards on the web side. The title and its site-wide share come from Harbor's batch.
 */
type Ctx = Context<{ Bindings: Env }>;
export interface YearCard { name: string | null; turns: number; private: boolean; adult: boolean; cover: string | null }
/**
 * The rhythm of the year (Harbor 2026-12-12): turns per Taipei clock hour and per weekday (Monday first), chat days,
 * the busiest day, the longest run of chat days, conversations and the longest one (named like the top cards), cards
 * past 10 replies and under 3, and the share of members with fewer replies (batch only). Null for a summary Harbor
 * stored before these fields.
 */
export interface YearRhythm {
  hours: number[]; weekdays: number[]; activeDays: number; lastChatDay: string | null; busiestDay: string | null; busiestDayTurns: number;
  longestChatStreak: number; chatStreakFrom: string | null; conversations: number; longestChat: YearCard | null;
  cardsOver10: number; cardsBrief: number; turnsAbove: number | null;
}
/** An earned badge as the year report shows it: name in the reader's language, icon art and the badge wall's rarity. */
export interface YearBadge { key: string; name: string; icon: string; rarity: BadgeRarity }
export interface YearReport {
  firstChatDay: string | null; turns: number; cards: number; topCards: YearCard[]; latestChatAt: string | null;
  checkinDays: number; longestCheckinStreak: number; badges: number; author: { published: number; turns: number } | null;
  /** Up to nine earned badges, rarest first, and how many members hold the first one (null for list badges and common ones). */
  badgeShow: YearBadge[]; rarestHolders: number | null;
  rhythm: YearRhythm | null;
  /** Year title and the share of this app's members holding it (0–1; null before Harbor's batch counted it). */
  title: YearTitle; titleShare: number | null;
  /** When Harbor's numbers stop (RFC3339): the cutoff, or today's 04:00 in a preview. */
  cutoff: string;
}
type WorkTurns = { workId: string; turns: number };
type Summary = Omit<YearReport, 'topCards' | 'badges' | 'author' | 'badgeShow' | 'rarestHolders' | 'rhythm'> & { topCards: WorkTurns[]; rhythm: (Omit<YearRhythm, 'longestChat'> & { longestChat: WorkTurns | null }) | null };
const RHYTHM_KEYS = ['hours', 'weekdays', 'activeDays', 'lastChatDay', 'busiestDay', 'busiestDayTurns', 'longestChatStreak', 'chatStreakFrom', 'conversations', 'longestChat', 'cardsOver10', 'cardsBrief', 'turnsAbove'] as const;

const START = Date.parse(XMAS_2026.yearReport.start), END = Date.parse(XMAS_2026.yearReport.end);
/** Outside [start, end): 404 not_open before any Harbor call. */
export function requireYearReportOpen(now = Date.now()): void {
  if (now < START || now >= END) throw new HttpError(404, 'not_open');
}

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const day = (v: unknown) => v === null || typeof v === 'string';
function validSummary(b: Record<string, unknown> | null): Summary | null {
  if (!b || typeof b.cutoff !== 'string' || Number.isNaN(Date.parse(b.cutoff)) || ![b.turns, b.cards, b.checkinDays, b.longestCheckinStreak].every(count) || !day(b.firstChatDay) || !day(b.latestChatAt) || !Array.isArray(b.topCards)) return null;
  const top = b.topCards as { workId?: unknown; turns?: unknown }[];
  if (!top.every(t => typeof t?.workId === 'string' && count(t.turns))) return null;
  if (!YEAR_TITLES.includes(b.title as YearTitle)) return null;
  const share = b.titleShare ?? null;
  if (share !== null && !(typeof share === 'number' && share >= 0 && share <= 1)) return null;
  const rhythm = b.hours === undefined ? null : validRhythm(b);
  if (rhythm === undefined) return null;
  const base = Object.fromEntries(Object.entries(b).filter(([k]) => !(RHYTHM_KEYS as readonly string[]).includes(k)));
  return { ...base, titleShare: share, rhythm } as unknown as Summary;
}
const counts = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(count);
const workTurns = (v: unknown) => v === null || (typeof (v as WorkTurns)?.workId === 'string' && count((v as WorkTurns).turns));
/** undefined = malformed */
function validRhythm(b: Record<string, unknown>): Summary['rhythm'] | undefined {
  const above = b.turnsAbove ?? null;
  if (!counts(b.hours, 24) || !counts(b.weekdays, 7) || ![b.activeDays, b.busiestDayTurns, b.longestChatStreak, b.conversations, b.cardsOver10, b.cardsBrief].every(count)
    || ![b.lastChatDay ?? null, b.busiestDay ?? null, b.chatStreakFrom ?? null].every(day) || !workTurns(b.longestChat ?? null)
    || !(above === null || (typeof above === 'number' && above >= 0 && above <= 1))) return undefined;
  return Object.fromEntries(RHYTHM_KEYS.map(k => [k, b[k] ?? null])) as Summary['rhythm'];
}

/**
 * Work id → card: unhosted cards by their Harbor role, hosted ones through works. One row per match; the first wins.
 * CROSS JOIN keeps the ≤3 wanted ids as the outer loop, so each branch is a unique-index probe per id; the cover flags
 * are one more probe on card_numbers' (provider, source_role_id) unique index per matched card.
 */
const CARDS_OF_WORKS = `SELECT m.work_id, c.names, c.rating, (${listed(true, 'c')}) AS listed, c.background_url,
  cn.cover_author_sensitive, cn.cover_review_sensitive FROM (
  SELECT j.value AS work_id, c.id AS card_id FROM json_each(?2) j CROSS JOIN cards c ON c.provider=?1 AND c.source_role_id=j.value
  UNION ALL
  SELECT j.value, c.id FROM json_each(?2) j CROSS JOIN works w ON w.id=j.value CROSS JOIN cards c ON c.provider=w.source_provider AND c.source_role_id=w.source_role_id
) m CROSS JOIN cards c ON c.id=m.card_id
LEFT JOIN card_numbers cn ON cn.provider=c.provider AND cn.source_role_id=c.source_role_id`;
type CardOfWork = { work_id: string; names: string; rating: string | null; listed: number; background_url: string | null; cover_author_sensitive: number | null; cover_review_sensitive: number | null };

/**
 * Earned badges, counted the way the badge wall counts them (each defined badge once: active awards, rank badges,
 * a live Discord link) in one read on the per-member indexes. The wall itself (badgeCollection) runs a dozen
 * statements including the metric sweep; a year-report open must not cost that at the 12/31 spike. A server boost
 * and a metric threshold crossed since the last hourly sweep are the only things the wall shows that this misses.
 */
const EARNED_BADGES = `SELECT d.key, d.icon, d.category, d.titles FROM (
  SELECT badge AS k FROM community_awards WHERE member_id=?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?2)
  UNION SELECT 'rank_'||zone||'_'||window||'_'||band FROM rank_awards WHERE member_id=?1
  UNION SELECT 'discord_linked' FROM discord_links WHERE member_id=?1 AND state='active'
) u JOIN community_badge_definitions d ON d.key=u.k`;
type EarnedRow = { key: string; icon: string; category: string; titles: string };
const SHOWN_BADGES = 9;

/**
 * Rarest first: the badge wall's rarity, then fewer holders, then the key. Holder counts are the badge wall's
 * 30-minute census (one shared snapshot, not a read per report); list badges are not in it.
 */
async function badgeShowcase(c: Ctx, rows: EarnedRow[], lang: string): Promise<{ badgeShow: YearBadge[]; rarestHolders: number | null }> {
  if (!rows.length) return { badgeShow: [], rarestHolders: null };
  const holders = (await holderCounts(c.env).catch(() => null))?.holders ?? {};
  const rank = (r: BadgeRarity) => BADGE_RARITIES.indexOf(r);
  const list = rows.map(r => ({ ...r, rarity: badgeRarity(r), held: holders[r.key] ?? Infinity }))
    .sort((a, b) => rank(b.rarity) - rank(a.rarity) || a.held - b.held || (a.key < b.key ? -1 : 1));
  const first = list[0];
  return {
    badgeShow: list.slice(0, SHOWN_BADGES).map(b => ({ key: b.key, name: badgeText(JSON.parse(b.titles) as Record<string, string>, lang), icon: b.icon, rarity: b.rarity })),
    rarestHolders: first.rarity !== 'common' && Number.isFinite(first.held) ? first.held : null,
  };
}

/** What the cache keeps: everything but card names and covers. The work ids stay in here and never reach a response. */
type Frozen = Omit<YearReport, 'topCards' | 'rhythm'> & Pick<Summary, 'topCards' | 'rhythm'>;
async function compose(c: Ctx, member: Member, s: Summary, lang: string): Promise<Frozen> {
  const db = c.env.DB;
  const [published, author, earned] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM cards WHERE author_num_id=? AND provider=? AND status='approved'").bind(member.externalId, member.provider).first<number>('n'),
    db.prepare('SELECT author_turns FROM badge_qualifications WHERE member_id=?').bind(member.id).first<number>('author_turns'),
    db.prepare(EARNED_BADGES).bind(member.id, Date.now()).all<EarnedRow>(),
  ]);
  return {
    firstChatDay: s.firstChatDay, turns: s.turns, cards: s.cards, topCards: s.topCards, latestChatAt: s.latestChatAt,
    checkinDays: s.checkinDays, longestCheckinStreak: s.longestCheckinStreak,
    badges: earned.results.length,
    ...(await badgeShowcase(c, earned.results, lang)),
    rhythm: s.rhythm,
    author: published ? { published, turns: author ?? 0 } : null,
    title: s.title, titleShare: s.titleShare, cutoff: s.cutoff,
  };
}

/** Card names and covers, read on every request (≤4 ids, unique-index probes): a card its author just made private or a reviewer restricted must not keep its name for the cache's hour. */
async function withCards(c: Ctx, member: Member, s: Frozen, lang: string): Promise<YearReport> {
  const db = c.env.DB;
  const works = [...new Set([...s.topCards, ...(s.rhythm?.longestChat ? [s.rhythm.longestChat] : [])].map(t => t.workId))];
  const [cards, nsfw] = await Promise.all([
    works.length
      ? db.prepare(CARDS_OF_WORKS).bind(member.provider, JSON.stringify(works)).all<CardOfWork>()
      : Promise.resolve({ results: [] }),
    memberNsfw(db, member.id),
  ]);
  const byWork = new Map<string, CardOfWork>();
  for (const r of cards.results) if (!byWork.has(r.work_id)) byWork.set(r.work_id, r);
  const named = ({ workId, turns }: WorkTurns): YearCard => {
    const row = byWork.get(workId);
    const adult = !!row && isAdult(row), open = !!row?.listed;
    const shown = open && (!adult || nsfw.showNsfw);
    const cover = shown && row!.background_url && !effectiveCover(row!, row!.background_url) ? row!.background_url : null;
    return { name: shown ? pickLocale(JSON.parse(row!.names) as Localized, lang) : null, turns, private: !open, adult, cover };
  };
  return { ...s, topCards: s.topCards.map(named), rhythm: s.rhythm && { ...s.rhythm, longestChat: s.rhythm.longestChat && named(s.rhythm.longestChat) } };
}

/** Composed reports live an hour per member and language in this colo's cache: Harbor's numbers are frozen at the cutoff, so only the badge count can move, and an hour is fine for that. Card names are not in it (withCards). */
export const yearReportCache = { name: 'year-report-v4' };
const CACHE_SECONDS = 3600;

export async function yearReport(c: Ctx, member: Member): Promise<{ report: YearReport } | { report: null; unavailable: true }> {
  // The page reads again right before it draws a poster (?for=poster); that is not another open.
  const opened = async (outcome: 'success' | 'unavailable' | 'denied' | 'error' | 'not_open') => { if (c.req.query('for') !== 'poster') await bumpOp(c.env.DB, 'campaign', 'year_report_open', outcome); };
  // Before the window only Harbor's preview list reads it (Harbor serves them a preview counted to today's 04:00).
  const early = Date.now() < START;
  try {
    if (!early || !(await previewStatus(c)).listed) requireYearReportOpen();
  } catch (error) {
    await opened('not_open');
    throw error;
  }
  const lang = c.req.query('lang') ?? 'zh';
  const key = new Request(`https://year-report.internal/${early ? 'preview/' : ''}${encodeURIComponent(member.id)}/${encodeURIComponent(lang)}`);
  const cache = await caches.open(yearReportCache.name).catch(() => null);
  const hit = await cache?.match(key).catch(() => undefined);
  try {
    if (hit) {
      const report = await withCards(c, member, await hit.json<Frozen>(), lang);
      await opened('success');
      return { report };
    }
    const summary = validSummary(await harbor(c, `/open/v1/me/year-summary?year=${XMAS_2026.yearReport.year}`));
    if (!summary) {
      await opened('unavailable');
      return { report: null, unavailable: true };
    }
    const frozen = await compose(c, member, summary, lang);
    await cache?.put(key, new Response(JSON.stringify(frozen), { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } })).catch(() => {});
    const report = await withCards(c, member, frozen, lang);
    await opened('success');
    return { report };
  } catch (error) {
    await opened(error instanceof HttpError && error.status === 403 ? 'denied' : 'error');
    throw error;
  }
}
