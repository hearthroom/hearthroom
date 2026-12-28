import { RETIRED_BADGES } from './community-badges';
import { XMAS_2026_BADGES } from './xmas-2026';
/**
 * 徽章稀有度（設計檔位）與它決定的兩個數：成就點（AP）、可領的積分。
 * 依「拿到有多難」分六階：普通、精良、稀有、史詩、傳說、全服唯一。檔位由設計者指定，不跟持有人數變動；
 * 實際持有率另外顯示。門檻在 migrations 的目錄裡，這裡照 key 對應，新目錄沒登記的落到類別預設。
 */
export const BADGE_RARITIES = ['common', 'fine', 'rare', 'epic', 'legendary', 'unique'] as const;
export type BadgeRarity = typeof BADGE_RARITIES[number];

/** 成就點：拿到就固定，撤銷時扣回。榜單榮譽每拿一次計一次。 */
export const BADGE_AP: Record<BadgeRarity, number> = { common: 5, fine: 10, rare: 15, epic: 40, legendary: 100, unique: 300 };

const BY_KEY: Record<string, BadgeRarity> = {
  creator_works_10: 'rare', creator_followers_10: 'rare', creator_favorited_10: 'rare',
  creator_works_30: 'epic', creator_followers_100: 'epic', creator_favorited_100: 'epic', creator_featured: 'epic',
  invite_10: 'rare', invite_30: 'epic', invite_100: 'legendary',
  spend_2: 'rare', spend_3: 'epic', spend_4: 'legendary',
  // 開站元老約八成成員都有，2026-11-20 從稀有改普通
  opening_veteran: 'common', member_anniversary: 'rare', beta_veteran: 'epic',
  player_explorer_50: 'rare', player_favorites_50: 'rare',
  player_commenter_10: 'rare', player_liked_10: 'rare', player_commenter_100: 'epic', player_liked_100: 'epic',
  community_level_10: 'rare', community_level_20: 'epic',
  invite_paid_10: 'epic',
  player_explorer_100: 'epic', player_explorer_300: 'legendary', player_follows_20: 'rare', player_follows_50: 'epic', player_favorites_100: 'epic',
  player_scout_1: 'rare', player_scout_5: 'epic', player_scout_20: 'legendary', player_rater_50: 'rare',
  server_booster: 'epic',
  // 成就第一批（2026-11-23）：依實際拿到的比例定檔，見「綺夢成就表·修訂版」
  player_turns_500: 'rare', player_turns_2500: 'epic', player_turns_10000: 'legendary',
  player_devoted_150: 'rare', player_devoted_500: 'epic', player_devoted_1500: 'legendary',
  player_commenter_300: 'legendary', player_liked_500: 'legendary',
  creator_followers_300: 'legendary', creator_favorited_1000: 'legendary', honor_same_card_crown: 'legendary',
  // 成就第二、三批（2026-11-30），同一份修訂表
  creator_players_200: 'rare', creator_players_500: 'epic', creator_players_1500: 'legendary',
  creator_turns_10000: 'rare', creator_turns_50000: 'epic', creator_turns_200000: 'legendary',
  creator_rated_50: 'rare', creator_rated_150: 'epic', creator_rated_500: 'legendary',
  creator_acclaimed_1: 'rare', creator_acclaimed_2: 'epic', creator_acclaimed_3: 'legendary',
  creator_earned_50k: 'rare', creator_earned_200k: 'epic', creator_earned_600k: 'legendary',
  supporter_month_3: 'rare', supporter_month_12: 'epic',
  modder_featured_3: 'rare', modder_featured_10: 'epic',
  // 2026 聖誕季（一枚成就三種形態，通行證滿級）：免費精良、標準稀有、高級史詩。只是顯示的檔位，0 成就點、不上榜
  event_xmas_2026_t1: 'fine', event_xmas_2026_t2: 'rare', event_xmas_2026_t3: 'epic',
};
/** 管理員發的活動、比賽徽章是限時限量的；unique 類別是全服唯一。 */
const BY_CATEGORY: Record<string, BadgeRarity> = { event: 'epic', contest: 'epic', unique: 'unique' };

const HONOR = /^rank_(?:clean|all)_(day|week|month)_(1|3|10)$/;
const WINDOWS = ['day', 'week', 'month'];
const BANDS = ['1', '3', '10'];

export function badgeRarity(badge: { key: string; category: string }): BadgeRarity {
  // 全服唯一（sole_<名>）由第一個達成的人獨得；第 2–10 位拿先驅版（sole_<名>_pioneer）
  if (badge.key.startsWith('sole_')) return badge.key.endsWith('_pioneer') ? 'epic' : 'unique';
  // 年冠全站唯一，年度十傑次之（annual_<zone>_<year>_<1|10>）
  const annual = /^annual_(?:clean|all)_\d{4}_(1|10)$/.exec(badge.key);
  if (annual) return annual[1] === '1' ? 'unique' : 'epic';
  // 榜單榮譽照期別×名次算：月榜第一最難；週榜第一、月榜前三次之；其餘都是稀有
  const honor = HONOR.exec(badge.key);
  if (honor) {
    const score = WINDOWS.indexOf(honor[1]) + (BANDS.length - 1 - BANDS.indexOf(honor[2]));
    return score >= 4 ? 'legendary' : score === 3 ? 'epic' : 'rare';
  }
  return BY_KEY[badge.key] ?? BY_CATEGORY[badge.category] ?? 'common';
}
/**
 * 2026 聖誕季的三種形態：稀有度跟著買哪一張通行證走。付費只買外觀，不買名次與等級，
 * 所以 0 成就點、不進任何成就榜（achievement-board.ts 的 SQL 也排除）。聖誕精選（event_xmas_2026_pick）是憑作品拿的，照一般活動徽章算。
 */
export const PAID_BADGES: readonly string[] = XMAS_2026_BADGES.map(b => b.badge);
export const badgeAp = (badge: { key: string; category: string }) => PAID_BADGES.includes(badge.key) ? 0 : BADGE_AP[badgeRarity(badge)];

/**
 * 每枚徽章可領一次的積分（活動點數池，7,200 積分約 1 美元）。依稀有度：普通 100、稀有 500、史詩 2,000、傳說 6,000；
 * 全服唯一各自在 REWARD_BY_KEY 定。不發積分的：榜單榮譽（結算時已發獎金）、消費（疊在儲值贈送上會超過定價憲章 6% 上限）、
 * 活動與比賽（每次活動自己定）、元老（只看註冊時間，不是成就）。
 */
/** 徽章單筆獎勵上限，對齊平台活動點數池單筆上限可設最高值；高於現行池上限的改動另通知團隊負責人。 */
export const MAX_BADGE_REWARD = 1_000_000;
export const BADGE_REWARD: Record<BadgeRarity, number> = { common: 100, fine: 250, rare: 500, epic: 2000, legendary: 6000, unique: 30000 };
const NO_REWARD_CATEGORIES = new Set(['rank', 'spend', 'event', 'contest']);
const NO_REWARD_KEYS = new Set(['beta_veteran', 'opening_veteran']);
/** 個別定價的徽章獎勵（優先於稀有度預設）；0＝只有徽章，不發積分。 */
export const REWARD_BY_KEY: Record<string, number> = {
  // 燈塔守護者：達成者至少帶來 100 筆首次儲值；超過活動點數池單筆上限（3 萬）前要先調高上限
  sole_lighthouse: 100_000,
  // 首位星輝：發積分會疊在儲值贈送上、可能超過定價憲章 6% 上限，owner 裁決前只給徽章
  sole_starlight: 0,
  // 已停止發放的關注作者、收藏卡片（shared/community-badges.ts 的 RETIRED_BADGES）：已拿到但沒領的不再發積分
  player_follows_5: 0, player_follows_20: 0, player_follows_50: 0,
  player_favorites_10: 0, player_favorites_50: 0, player_favorites_100: 0,
  // 成就第一批新增的 15 枚（PM 2026-11-24）：成本算完、老闆定數字前只給徽章；改名的舊徽章照稀有度不變
  player_explorer_3: 0,
  player_turns_50: 0, player_turns_500: 0, player_turns_2500: 0, player_turns_10000: 0,
  player_devoted_30: 0, player_devoted_150: 0, player_devoted_500: 0, player_devoted_1500: 0,
  player_commenter_300: 0, player_liked_5: 0, player_liked_500: 0,
  creator_followers_300: 0, creator_favorited_1000: 0, honor_same_card_crown: 0,
  // 第二、三批同樣先只給徽章（月卡在消費類，本來就不發積分）
  ...Object.fromEntries([
    'creator_players_50', 'creator_players_200', 'creator_players_500', 'creator_players_1500',
    'creator_turns_1000', 'creator_turns_10000', 'creator_turns_50000', 'creator_turns_200000',
    'creator_rated_10', 'creator_rated_50', 'creator_rated_150', 'creator_rated_500',
    'creator_acclaimed_1', 'creator_acclaimed_2', 'creator_acclaimed_3',
    'creator_earned_10k', 'creator_earned_50k', 'creator_earned_200k', 'creator_earned_600k',
    'modder_featured_1', 'modder_featured_3', 'modder_featured_10',
  ].map(key => [key, 0])),
};

/** 開始對話類高檔位徽章：在改計 Harbor 付費回合與調整防刷門檻前受凍結規則控管（預設全部歸零，亦支援截止時間制＋排除名單）。 */
export const CONVERSATION_REWARD_FROZEN_KEYS = new Set([
  'player_explorer_50',
  'player_explorer_100',
  'player_explorer_300',
  'sole_wanderer',
  'sole_wanderer_pioneer',
]);

export type ConversationRewardFreeze =
  | { mode: 'all' }
  | { mode: 'cutoff'; cutoffMs: number; excludedMembers: ReadonlySet<string> }
  | { mode: 'off' };

/**
 * 解析開始對話類徽章的積分凍結模式（fail-closed：未設、空值或無效格式一律視同全部歸零）：
 * - "all"（預設）：全部未領歸零
 * - ISO-8601 時間或毫秒時間戳：截止前已取得且不在排除名單者仍可領原積分，其餘為 0
 * - "off"：不凍結
 */
export function parseConversationRewardFreeze(
  rawMode?: string | null,
  rawExcluded?: string | null,
): ConversationRewardFreeze {
  const trimmed = (rawMode ?? '').trim();
  if (trimmed === 'off') return { mode: 'off' };
  if (!trimmed || trimmed === 'all') return { mode: 'all' };
  const cutoffMs = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
  if (!Number.isSafeInteger(cutoffMs) || cutoffMs <= 0) return { mode: 'all' };
  const excludedMembers = new Set(
    (rawExcluded ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );
  return { mode: 'cutoff', cutoffMs, excludedMembers };
}

export interface BadgeRewardContext {
  freeze?: ConversationRewardFreeze;
  memberId?: string;
  state?: 'earned' | 'locked' | 'revoked' | 'expired';
  earnedAt?: number | null;
}

export function badgeReward(
  badge: { key: string; category: string },
  context?: BadgeRewardContext,
): number {
  if (badge.key in REWARD_BY_KEY) return REWARD_BY_KEY[badge.key];
  if (NO_REWARD_CATEGORIES.has(badge.category) || NO_REWARD_KEYS.has(badge.key) || (RETIRED_BADGES.has(badge.key) && !badge.key.startsWith('sole_'))) return 0;
  if (CONVERSATION_REWARD_FROZEN_KEYS.has(badge.key)) {
    const freeze = context?.freeze ?? { mode: 'all' };
    if (freeze.mode === 'all') return 0;
    if (freeze.mode === 'cutoff') {
      const excluded = freeze.excludedMembers.size > 0 && (!context?.memberId || freeze.excludedMembers.has(context.memberId));
      const eligible =
        context?.state === 'earned' &&
        typeof context.earnedAt === 'number' &&
        Number.isFinite(context.earnedAt) &&
        context.earnedAt < freeze.cutoffMs &&
        !excluded;
      if (!eligible) return 0;
    }
  }
  return BADGE_REWARD[badgeRarity(badge)];
}
