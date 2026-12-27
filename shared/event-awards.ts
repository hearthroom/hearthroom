import { noticeNote } from "./notice-note";

/** 發獎名單頁的資料形狀，Worker 與網頁共用。 */
export type AwardStatus = "pending_review" | "reviewed" | "releasing" | "partial" | "done";
export type AwardPrize = "rank" | "entry";
export type AwardAction = "exclude" | "restore";
/** 付款沒完成的原因；畫面照這個代碼顯示。 */
export type PayoutReason =
  | "over_limit" | "pool_disabled" | "pool_not_configured" | "pool_insufficient" | "usage_mismatch"
  | "unauthorized" | "unavailable" | "account_not_found" | "key_conflict" | "terms_mismatch" | "rejected";

export interface AwardProposal { id: number; cardId: number; action: AwardAction; reason: string; by: string; at: number; mine: boolean }
export interface AwardExclusion { id: number; reason: string; until: number; appeal: "none" | "open" | "resolved" }
export interface AwardPayout { key: string; prize: AwardPrize; part: number; parts: number; amount: number; status: "pending" | "paid" | "manual"; reason: PayoutReason | null }
export interface AwardCard {
  cardId: number; name: string | null; adultHidden?: true; author: string; accountNo: number;
  rank: number | null; heat: number; talks: number;
  /** 讀不到熱度：不排名次，仍有參賽獎。 */
  unscored?: true;
  prizes: AwardPrize[]; credits: number;
  /** unlisted：現在不在公開名單；withdrawn：已經退出。兩者都不發獎。 */
  state: "listed" | "excluded" | "unlisted" | "withdrawn";
  exclusion?: AwardExclusion; proposal?: AwardProposal; payouts?: AwardPayout[];
}
/** 跟上次核對時相比的變動。名次是 null 表示沒有名次。 */
export interface AwardChange { cardId: number; name: string | null; kind: "unlisted" | "withdrawn" | "excluded" | "restored" | "rank"; from?: number | null; to?: number | null }
export interface AwardListView {
  event: { id: string; title: Record<string, string> };
  canManage: boolean; status: AwardStatus; revision: number; createdAt: number; digest: string; expectedAt: number | null;
  reviewed: { by: string; at: number } | null; released: { by: string; at: number } | null;
  cards: AwardCard[]; changes: AwardChange[];
  totals: { cards: number; credits: number; payouts: number; paid: number; manual: number };
  /** 放行前還擋著的事；全部是空的才能放行。until：申訴期限還沒過。 */
  blocked: { proposals: number[]; appeals: number[]; until: number | null };
}
/** 作者收到的三種通知。 */
export const EVENT_AWARD_NOTICES = ["event_award", "event_award_excluded", "event_award_restored"] as const;
export const isAwardNotice = (kind: unknown): kind is (typeof EVENT_AWARD_NOTICES)[number] => EVENT_AWARD_NOTICES.includes(kind as (typeof EVENT_AWARD_NOTICES)[number]);

/** 只有日期的公布日：活動照台北時間排，讀者在哪都是同一天。 */
export const awardDate = (at: number, locale: string): string => new Intl.DateTimeFormat(locale, { timeZone: "Asia/Taipei", dateStyle: "long" }).format(at);
/** 理由放在「原因：…。」裡，句尾自帶的句號拿掉。 */
export const awardReason = (value: unknown): string => noticeNote(value, 500).replace(/[。．.]+$/, "");

/** 被剔除的通知還能不能申訴：期限沒過，也還沒結案或恢復。 */
export function appealOpen(extra: Record<string, unknown> | null | undefined, now: number): boolean {
  return typeof extra?.deadline === "number" && extra.deadline > now && !extra.closed;
}
