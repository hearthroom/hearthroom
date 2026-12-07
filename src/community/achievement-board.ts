import type { Env } from '../types';
import { snapshotNamespace } from '../snapshot-cache';
import { bumpOp } from '../ops-metrics';
import { PAID_BADGES, badgeAp } from '../../shared/badge-rarity';
import { ACHIEVEMENT_BOARDS, AUTHOR_CATEGORIES, UNRANKED_CATEGORIES, levelOf, type AchievementBoard, type AchievementBoardKind } from '../../shared/achievements';

type Row = { member_id: string; badge: string; category: string; n: number };
type Member = { id: string; handle: string; display_name: string | null; avatar_url: string | null };
export interface RankedMember { memberId: string; ap: number }

const TAIPEI = 8 * 3600000;
/** 'YYYY-MM' 的起訖（台北時間） */
export function monthRange(period: string): { start: number; end: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { start: Date.UTC(year, month - 1, 1) - TAIPEI, end: Date.UTC(year, month, 1) - TAIPEI };
}
export const currentMonth = (now = Date.now()) => new Date(now + TAIPEI).toISOString().slice(0, 7);

/**
 * 依榜別與週期算每位成員的成就點並排好（同分照公開 ID）。榜單榮譽每拿一次算一次，從 rank_awards 讀；
 * 其他徽章讀有效的獲獎紀錄。整張榜一次要讀約 14.6 萬行（2026-12-01），所以不在請求時算，見下方的排程預算。
 */
type Ranked = { order: RankedMember[]; members: Record<string, Member> };
async function computeBoard(env: Env, board: AchievementBoardKind, period: string): Promise<Ranked> {
    const now = Date.now();
    const range = period === 'all' ? null : monthRange(period);
    const window = range ? ' AND a.created_at>=? AND a.created_at<?' : '';
    const rankWindow = range ? ' AND r.awarded_at>=? AND r.awarded_at<?' : '';
    const publicLifetime = board === 'all' && period === 'all';
    const publicBadges = 'EXISTS(SELECT 1 FROM community_preferences p WHERE p.member_id=m.id AND p.public_badges=1)';
    const memberFilter = (badgeVisibility: string) => `m.account_class='normal' AND NOT EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)` +
      (board === 'all' ? ` AND ${badgeVisibility}
       AND NOT EXISTS(SELECT 1 FROM leaderboard_privacy l WHERE l.member_id=m.id AND l.anonymous=1)` : '');
    const categories = board === 'author' ? AUTHOR_CATEGORIES : null;
    const categoryFilter = categories ? ` AND d.category IN (${categories.map(() => '?').join(',')})` : ` AND d.category NOT IN (${UNRANKED_CATEGORIES.map(() => '?').join(',')})`;
    const categoryArgs = categories ?? UNRANKED_CATEGORIES;
    // Paid-only badges (PAID_BADGES) never rank: paying buys appearance, not a place.
    // The author board can seek by category. The overall lifetime board starts
    // from opted-in members to avoid reading private award history.
    const awardSource = categories
      ? 'community_badge_definitions d CROSS JOIN community_awards a ON a.badge=d.key CROSS JOIN members m ON m.id=a.member_id'
      : publicLifetime
        ? 'community_preferences p CROSS JOIN members m ON m.id=p.member_id CROSS JOIN community_awards a ON a.member_id=m.id CROSS JOIN community_badge_definitions d ON d.key=a.badge'
        : 'community_awards a JOIN community_badge_definitions d ON d.key=a.badge JOIN members m ON m.id=a.member_id';
    const awardMemberFilter = memberFilter(publicLifetime ? 'p.public_badges=1' : publicBadges);
    const awards = env.DB.prepare(`SELECT a.member_id,a.badge,d.category,1 AS n FROM ${awardSource}
      WHERE a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>?) AND a.badge NOT IN (${PAID_BADGES.map(() => '?').join(',')}) AND a.badge NOT LIKE 'rank\\_%' ESCAPE '\\' AND a.badge NOT LIKE 'creator\\_earned\\_%' ESCAPE '\\' AND ${awardMemberFilter}${categoryFilter}${window}`)
      .bind(now, ...PAID_BADGES, ...categoryArgs, ...(range ? [range.start, range.end] : []));
    const honors = env.DB.prepare(`SELECT r.member_id,'rank_'||r.zone||'_'||r.window||'_'||r.band AS badge,'rank' AS category,COUNT(*) AS n FROM rank_awards r JOIN members m ON m.id=r.member_id
      WHERE ${memberFilter(publicBadges)}${rankWindow} GROUP BY r.member_id,r.zone,r.window,r.band`).bind(...(range ? [range.start, range.end] : []));
    const [a, h] = await env.DB.batch<Row>([awards, honors]);
    const ap = new Map<string, number>();
    for (const r of [...a.results, ...h.results]) ap.set(r.member_id, (ap.get(r.member_id) ?? 0) + badgeAp({ key: r.badge, category: r.category }) * r.n);
    const ids = [...ap.keys()];
    const members: Record<string, Member> = {};
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      const rows = (await env.DB.prepare(`SELECT id,handle,display_name,avatar_url FROM members WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all<Member>()).results;
      for (const m of rows) members[m.id] = m;
    }
    const order = ids.filter(id => members[id]?.handle).map(id => ({ memberId: id, ap: ap.get(id)! }))
      .sort((x, y) => y.ap - x.ap || members[x.memberId].handle.localeCompare(members[y.memberId].handle));
    return { order, members };
}

/**
 * 排程預算（2026-12-01，D1 讀副本降級、讀取全壓到主庫時）：原本請求時 30 分鐘一格快取，一格過期各機房一起重算，
 * 每小時約 160 次、佔主庫讀取約四分之一。現在每分鐘的排程只重算已存且超過 30 分鐘的那幾張（作者榜與綜合榜的總榜、本月），
 * 請求只讀 KV（邊緣再快取 5 分鐘）；KV 沒有的（剛部署、新的月份、查過去月份）才在請求時算一次存起來。
 */
const BOARD_FRESH_MS = 30 * 60000;
const BOARD_KV_TTL = 40 * 86400;
type Stored = { value: Ranked; computedAt: number };
const boardKey = (env: Env, board: AchievementBoardKind, period: string) => `${snapshotNamespace(env)}:achievement-board-v2:${board}:${period}`;
async function store(env: Env, board: AchievementBoardKind, period: string, now: number): Promise<Ranked> {
  const value = await computeBoard(env, board, period);
  await env.CACHE.put(boardKey(env, board, period), JSON.stringify({ value, computedAt: now } satisfies Stored), { expirationTtl: BOARD_KV_TTL });
  return value;
}
/** 回傳這次重算了幾張 */
export async function refreshAchievementBoards(env: Env, now = Date.now()): Promise<number> {
  let refreshed = 0;
  for (const board of ACHIEVEMENT_BOARDS) for (const period of ['all', currentMonth(now)]) {
    const stored = await env.CACHE.get<Stored>(boardKey(env, board, period), 'json');
    // 只更新已經有人讀過的那幾張；沒存過的留給第一次請求算，排程不做冷啟動（每分鐘排程保持輕量）
    if (!stored || now - stored.computedAt < BOARD_FRESH_MS) continue;
    try { await store(env, board, period, now); } catch (error) { await bumpOp(env.DB, 'achievement_board', 'refresh', 'error'); throw error; }
    refreshed++;
  }
  if (refreshed) await bumpOp(env.DB, 'achievement_board', 'refresh', 'success', refreshed);
  return refreshed;
}
export async function rankedMembers(env: Env, board: AchievementBoardKind, period: string): Promise<Ranked> {
  const stored = await env.CACHE.get<Stored>(boardKey(env, board, period), { type: 'json', cacheTtl: 300 });
  return stored ? stored.value : store(env, board, period, Date.now());
}

export async function achievementBoard(env: Env, board: AchievementBoardKind, period: string, limit = 50): Promise<AchievementBoard> {
  const { order, members } = await rankedMembers(env, board, period);
  return {
    board, period,
    items: order.slice(0, limit).map((r, i) => {
      const m = members[r.memberId];
      return { rank: i + 1, ap: r.ap, level: levelOf(r.ap), author: { handle: m.handle, name: m.display_name ?? m.handle, avatar: m.avatar_url ?? '' } };
    }),
  };
}

/** 作者成就總榜上的名次（沒上榜回 null）。 */
export async function authorRankOf(env: Env, member: string): Promise<number | null> {
  const { order } = await rankedMembers(env, 'author', 'all');
  const i = order.findIndex(r => r.memberId === member);
  return i < 0 ? null : i + 1;
}
