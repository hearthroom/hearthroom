/**
 * 發獎名單（/v1/review/card-events/:id/awards）的讀寫與文字。
 * i18n-ignore：這一頁只給站方看，只有繁體中文；文字照 docs/studio/tasks/2026-12-23-event-award-release/copy.md。
 */
import type { AwardAction, AwardCard, AwardChange, AwardListView, AwardPayout, AwardPrize, AwardStatus, PayoutReason } from "../../../shared/event-awards";
import { ApiError } from "./api";
import { manage } from "./card-events";

const base = (event: string) => `/${encodeURIComponent(event)}/awards`;
export const fetchAwards = (event: string, token: string) => manage<AwardListView>(token, base(event));
/** 每個動作都回最新名單。同一個 operationId 重送不會做第二次。 */
export const awardStep = (event: string, step: string, operationId: string, token: string, body: Record<string, unknown> = {}) =>
  manage<AwardListView>(token, `${base(event)}/${step}`, "POST", { ...body, operationId });

export const STATUS_TEXT: Record<AwardStatus, string> = { pending_review: "待核對", reviewed: "已核對", releasing: "發放中", partial: "部分未發出", done: "已發完" };
export const PRIZE_TEXT: Record<AwardPrize, string> = { rank: "排名獎", entry: "參賽獎" };
export const REASON_TEXT: Record<PayoutReason, string> = {
  over_limit: "單筆超過上限", pool_disabled: "獎勵帳戶已停用", pool_not_configured: "獎勵帳戶未設定", pool_insufficient: "獎勵帳戶餘額不足", usage_mismatch: "積分用途設定不符",
  unauthorized: "發放授權失效", unavailable: "發放服務暫時無法連線", account_not_found: "收款帳號失效", key_conflict: "發放編號重複", terms_mismatch: "收據與發放內容不符", rejected: "發放被拒絕",
};
const ERROR_TEXT: Record<string, string> = {
  event_awards_not_ready: "名單還沒產生。",
  event_awards_released: "名單已經放行，不能再改。",
  event_award_mark_conflict: "這筆提案剛被處理過，已顯示最新名單。",
  event_award_self_confirm: "自己提出的提案要由另一位管理員確認。",
  event_awards_heat_unavailable: "暫時讀不到熱度，名單沒有變動。請稍後再試。",
  event_award_payout_conflict: "這筆發放的狀態剛有變動，已顯示最新名單。",
};
/** 頁面自己有位置說的三種（變動、待確認、尚未核對）回空字串。 */
const SHOWN = ["event_awards_changed", "event_awards_pending", "event_awards_not_reviewed", "event_awards_appeal_open", "event_awards_appeal_until"];
export const awardErrorText = (e: unknown): string =>
  e instanceof ApiError ? (SHOWN.includes(e.code) ? "" : ERROR_TEXT[e.code] ?? e.message) : "沒有連上伺服器，請再試一次。";
/** 名單已經不是畫面上這樣：關掉確認框、換成最新的名單。 */
export const stale = (e: unknown): e is ApiError => e instanceof ApiError && (e.status === 409 || e.code === "event_award_self_confirm");

const NUMBER = new Intl.NumberFormat("zh-Hant");
export const num = (n: number) => NUMBER.format(n);
const TIME = new Intl.DateTimeFormat("zh-Hant", { dateStyle: "medium", timeStyle: "short", hour12: false, timeZone: "Asia/Taipei" });
export const time = (ms: number) => TIME.format(ms);

export const cardLabel = (c: { cardId: number; name: string | null; adultHidden?: true }) => c.name ?? (c.adultHidden ? "成人卡片" : `#${c.cardId}`);
export const prizeText = (p: AwardPayout) => PRIZE_TEXT[p.prize] + (p.parts > 1 ? `（第 ${p.part} 筆，共 ${p.parts} 筆）` : "");
export function changeText(c: AwardChange, name: string): string {
  if (c.kind === "rank") return `「${name}」名次 ${c.from ?? "無"} → ${c.to ?? "無"}`;
  return `「${name}」${{ unlisted: "已下架", withdrawn: "作者已退出", excluded: "已剔除", restored: "已恢復" }[c.kind]}`;
}

export type RowAction = "exclude" | "restore" | "appeal" | "resolve" | "cancel";
export const ACTION_TEXT: Record<RowAction, string> = { exclude: "提出剔除", restore: "提出恢復", appeal: "標記有申訴", resolve: "標記已處理", cancel: "撤回" };
/** 表格列上的按鈕。管理員的待確認提案在上方區塊處理，列上不重複放。 */
export function rowActions(card: AwardCard, view: Pick<AwardListView, "canManage" | "released">): RowAction[] {
  if (view.released) return [];
  if (card.proposal) return !view.canManage && card.proposal.mine ? ["cancel"] : [];
  if (card.state === "listed") return ["exclude"];
  if (card.state !== "excluded") return [];
  return [...(view.canManage ? [card.exclusion!.appeal === "open" ? "resolve" as const : "appeal" as const] : []), "restore"];
}
export const PROPOSED: Record<AwardAction, { chip: string; said: string; confirm: string }> = {
  exclude: { chip: "待確認剔除", said: "提出剔除", confirm: "確認剔除" },
  restore: { chip: "待確認恢復", said: "提出恢復", confirm: "確認恢復" },
};
