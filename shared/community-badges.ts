export const BADGE_ICONS = ['discord','spark','flame','lantern','star','crown','award','book','featured','heart','users','compass','bookmark','chat','pen','seedling','clock','veteran-beta','veteran-launch','invite-1','invite-2','invite-3','invite-4','spend-1','spend-2','spend-3','spend-4','xmas-1','xmas-2','xmas-3','xmas-4','xmas-5','xmas-pick'] as const;
export type BadgeIcon = typeof BADGE_ICONS[number];
/** Catalog sections in display order; unknown categories fall to the end. */
export const BADGE_CATEGORIES = ['rank','creation','invite','member','play','social','activity','connection','supporter','spend','event','contest'] as const;
/** How many earned badges a member can pin beside their profile. */
export const FEATURED_LIMIT = 5;
export interface BadgeDefinition { key:string; icon:BadgeIcon; category:string; titles:Record<string,string>; descriptions:Record<string,string> }
export interface BadgeProgress { value:number; target:number; unit?:'xp'|'days' }
/**
 * ap：這枚徽章一次值多少成就點（依稀有度）；share：全站持有率（百分比，一位小數）；ordinal：這位成員是第幾位拿到的
 * （比他早拿到的人數加一，同一批補發的同名次）。share／ordinal 只在已取得時有。
 * reward／claim 只在本人的收藏裡有：這枚可領多少積分、領取狀態（沒領過就沒有 claim）。
 * taken：全服唯一徽章已經有人拿走（別人的，所以這枚再也拿不到）；holder 是那位的公開 ID，他沒公開徽章就不給。
 */
export interface CollectedBadge extends BadgeDefinition { state:'earned'|'locked'|'revoked'|'expired'; earnedAt:number|null; expiresAt:number|null; progress?:BadgeProgress; count?:number; firstAt?:number|null; lastAt?:number|null; lastPeriod?:string; ap?:number; share?:number; ordinal?:number; reward?:number; claim?:'pending'|'paid'|'void'|'rejected'; claimAmount?:number; taken?:boolean; holder?:string; series?:BadgeSeries; pausedMet?:boolean; retired?:boolean }
/** ap：已取得徽章的成就點合計（榜單榮譽每次都算）；level：依 ap 的成就等級；authorRank：作者成就總榜名次（沒上榜為 null） */
/** 同一個計數的一組徽章（成就頁在組前加小標與說明） */
export type BadgeSeries='explorer';
export interface BadgeCollection { items:CollectedBadge[]; featured:string[]; refreshing?:boolean; public?:boolean; ap?:number; level?:number; authorRank?:number|null }
export function badgeText(values:Record<string,string>,locale:string):string { return values[locale] || values.en || values['zh-Hant'] || Object.values(values)[0] || ''; }

/**
 * 預設不公開的徽章（本人選為展示才出現在公開徽章牆與留言、個人頁、卡片旁的身分）：消費類（spend_*、首位星輝、30日パス月數）
 * 與作者返點（creator_earned_*，成就第二批）。這幾類會透露花了或賺了多少。
 */
export const privateByDefault = (key: string) => /^(spend_|sole_starlight|supporter_month_|creator_earned_)/.test(key);

/**
 * 已停止發放的徽章（owner 2026-12-01）：關注作者、收藏卡片兩組零成本又沒有上限，刷不出差距。目錄的 metric 已清空所以不再發；
 * 沒拿到的不顯示，拿到的保留並標示「已停止發放」，沒領的積分歸零（shared/badge-rarity.ts）。
 */
export const RETIRED_BADGES: ReadonlySet<string> = new Set([
  'player_follows_5', 'player_follows_20', 'player_follows_50',
  'player_favorites_10', 'player_favorites_50', 'player_favorites_100',
  // 2026-12-02 修訂表以外的一般舊成就（owner 決定；年度、Discord 與社群等級不動）
  'player_scout_1', 'player_scout_5', 'player_scout_20', 'player_rater_10', 'player_rater_50',
  'player_first_play', 'player_saver', 'member_profile', 'member_anniversary', 'creator_featured',
  'invite_3', 'invite_10', 'invite_30', 'invite_100', 'invite_paid_10', 'opening_veteran', 'beta_veteran',
  // 2026-12-14 全服唯一與先驅版（owner 決定）：不再發，沒拿到的不顯示；拿到的保留，沒領的積分照舊可領（shared/badge-rarity.ts）
  ...['lighthouse', 'wanderer', 'starlight', 'treasured', 'beloved', 'eloquent', 'founder', 'triple_crown', 'double_crown', 'grand_slam']
    .flatMap(name => [`sole_${name}`, `sole_${name}_pioneer`]),
]);

/**
 * 成就頁按卷、按系列排（2026-12-01，同事建議）：卷是大區塊，系列是同一條件的一組徽章（從低到高排成一列），
 * 照修訂表的四卷，加一卷放社群與紀念。系列照這張表的順序，規則依 key 比對（先列先比）；沒對到的依類別歸卷、不分系列。
 * 名稱在 web 語系檔：badgeWall.volume.<卷>.title／note、badgeWall.series.<系列>.title。
 */
export const BADGE_VOLUMES = ['dreamer', 'patron', 'maker', 'stars', 'community'] as const;
export type BadgeVolume = typeof BADGE_VOLUMES[number];
export const BADGE_SHELVES: readonly { series: string; volume: BadgeVolume; match: RegExp }[] = [
  { series: 'explorer', volume: 'dreamer', match: /^(player_explorer_|sole_wanderer)/ },
  { series: 'turns', volume: 'dreamer', match: /^player_turns_/ },
  { series: 'devoted', volume: 'dreamer', match: /^player_devoted_/ },
  { series: 'commenter', volume: 'dreamer', match: /^(player_commenter_|sole_eloquent)/ },
  { series: 'liked', volume: 'dreamer', match: /^player_liked_/ },
  { series: 'rater', volume: 'dreamer', match: /^player_rater_/ },
  { series: 'scout', volume: 'dreamer', match: /^player_scout_/ },
  { series: 'modder', volume: 'dreamer', match: /^modder_featured_/ },
  { series: 'firsts', volume: 'dreamer', match: /^(player_first_play|player_saver)$/ },
  { series: 'spend', volume: 'patron', match: /^(spend_|sole_starlight)/ },
  { series: 'pass', volume: 'patron', match: /^supporter_month_/ },
  { series: 'works', volume: 'maker', match: /^(first_work|creator_works_|creator_featured|sole_founder)/ },
  { series: 'players', volume: 'maker', match: /^creator_players_/ },
  { series: 'creatorTurns', volume: 'maker', match: /^creator_turns_/ },
  { series: 'favorited', volume: 'maker', match: /^(creator_favorited_|sole_treasured)/ },
  { series: 'followers', volume: 'maker', match: /^(creator_followers_|sole_beloved)/ },
  { series: 'rated', volume: 'maker', match: /^creator_rated_/ },
  { series: 'acclaimed', volume: 'maker', match: /^creator_acclaimed_/ },
  { series: 'earned', volume: 'maker', match: /^creator_earned_/ },
  { series: 'daily', volume: 'stars', match: /^rank_(clean|all)_day_/ },
  { series: 'weekly', volume: 'stars', match: /^rank_(clean|all)_week_/ },
  { series: 'monthly', volume: 'stars', match: /^(rank_(clean|all)_month_|honor_same_card_crown$)/ },
  { series: 'crowns', volume: 'stars', match: /^(annual_|sole_(triple_crown|double_crown|grand_slam))/ },
  { series: 'invite', volume: 'stars', match: /^(invite_|sole_lighthouse)/ },
  { series: 'level', volume: 'community', match: /^community_level_/ },
  { series: 'member', volume: 'community', match: /^(member_|beta_veteran$|opening_veteran$|discord_linked$|server_booster$)/ },
  { series: 'retired', volume: 'community', match: /^(player_follows_|player_favorites_)/ },
];
const VOLUME_BY_CATEGORY: Record<string, BadgeVolume> = {
  play: 'dreamer', social: 'dreamer', spend: 'patron', creation: 'maker', rank: 'stars', invite: 'stars',
  member: 'community', activity: 'community', connection: 'community', supporter: 'community', event: 'community', contest: 'community',
};
/** 這枚徽章放在哪一卷、哪個系列（活動與比賽的徽章由管理員新增，歸「活動與比賽」；其他沒對到的不分系列） */
export function badgeShelf(badge: { key: string; category: string }): { volume: BadgeVolume; series: string } {
  // 停止發放的統一收在社群足跡卷的「已停止發放」，不散在原系列裡
  if (RETIRED_BADGES.has(badge.key)) return { volume: 'community', series: 'retired' };
  const shelf = BADGE_SHELVES.find(s => s.match.test(badge.key));
  if (shelf) return { volume: shelf.volume, series: shelf.series };
  return { volume: VOLUME_BY_CATEGORY[badge.category] ?? 'community', series: badge.category === 'event' || badge.category === 'contest' ? 'events' : '' };
}
