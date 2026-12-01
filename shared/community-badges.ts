export const BADGE_ICONS = ['discord','spark','flame','lantern','star','crown','award','book','featured','heart','users','compass','bookmark','chat','pen','seedling','clock','veteran-beta','veteran-launch','invite-1','invite-2','invite-3','invite-4','spend-1','spend-2','spend-3','spend-4'] as const;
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
]);
