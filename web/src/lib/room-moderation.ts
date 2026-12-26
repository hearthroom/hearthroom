/**
 * 聯機房間的檢舉：審核員這一側的型別、請求與規則（docs：studio/tasks/2026-12-25-mp-party-ui）。
 * 權限、迴避與限制級都由伺服器判；這裡只負責把結果說清楚。
 */
import { onBeforeUnmount, ref } from "vue";
import { ApiError } from "./api";
import { reportCardName } from "./card-reports";
import { communityRequest } from "./community";
import { i18n } from "./i18n";
import type { RoomReportReason } from "./rooms";

export const ROOM_QUEUE_API = "/moderation/room-reports";
export const ROOM_QUEUE_PAGE = 30;
export const ROOM_REASON_MAX = 2000;

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** 由輕到重，預設最輕的（owner 12-25）。更嚴重的走帳號處分。 */
export const ROOM_MUTES = { "1h": HOUR, "6h": 6 * HOUR, "1d": DAY, "3d": 3 * DAY, "7d": 7 * DAY } as const;
export type RoomMute = keyof typeof ROOM_MUTES;
export const ROOM_MUTE_KEYS = Object.keys(ROOM_MUTES) as RoomMute[];
export type RoomDisposition = "none" | `room_mute_${RoomMute}`;
export type RoomResult = "upheld" | "dismissed";

interface CaseBase {
  id: string;
  /** 唸得出來的短編號，只用來溝通與查找；開始處理、結案一律送 id。舊案件補上之前是空的。 */
  shortCode?: string | null;
  cardId: number | null;
  /** 各語言的卡名；卡已刪或伺服器沒給就用編號。 */
  cardNames?: Record<string, string> | null;
  restricted: boolean;
  targetHandle: string | null;
  targetDisplayName: string | null;
  count: number;
  revision: number;
  createdAt: number;
  dueAt: number;
  assignedTo: string | null;
  mine: boolean;
  canTakeOver?: boolean;
  closedAt: number | null;
  result: RoomResult | null;
  disposition: RoomDisposition | null;
}
export type RoomCaseRow = CaseBase;
export interface RoomQueue {
  items: RoomCaseRow[];
  hasNext: boolean;
  total?: number;
  blockedCount?: number;
  blockedReason?: "age" | "region";
}

export interface EvidenceLine {
  seq: number;
  at: number;
  speakerRole: string;
  asLead: boolean;
  fromAi: boolean;
  /** 只有明確是 true 才算本人輸入；缺值就是無法確認。 */
  confirmedHumanInput?: boolean;
  text: string;
  truncated?: boolean;
}
export interface RoomCaseReport {
  id: string;
  reporterCode: string;
  reason: RoomReportReason;
  note: string;
  anchorSeq: number | null;
  abusiveFlag: boolean;
  createdAt: number;
  evidencePurged: boolean;
  evidence: { messages: EvidenceLine[] } | null;
}
export interface RoomCase extends CaseBase {
  roomEndedAt: number | null;
  /** 沒有限制時整個欄位不出現。 */
  targetRoomMuteUntil?: number;
  targetMuteHistory?: { count: number; lastDuration: RoomMute | null; lastAt: number | null };
  internalNote: string | null;
  evidencePurged: boolean;
  reports: RoomCaseReport[];
  reportsHasNext: boolean;
}

export const fetchRoomQueue = (token: string, tab: "open" | "closed", offset = 0, limit = ROOM_QUEUE_PAGE) =>
  communityRequest<RoomQueue>(`${ROOM_QUEUE_API}?tab=${tab}&offset=${offset}&limit=${limit}`, token);
/** 每讀一次都會留下查看紀錄，所以動作之後不為了更新畫面而重讀。 */
export const fetchRoomCase = (token: string, id: string, offset = 0) =>
  communityRequest<RoomCase>(`${ROOM_QUEUE_API}/${encodeURIComponent(id)}?offset=${offset}`, token, "GET", undefined, undefined, (failure) => {
    if (failure.error === "age_verification_required" && failure.reason === "region") {
      throw new ApiError(403, i18n.global.t("roomReview.locked.regionOne"), failure.error, undefined, "region");
    }
  });
export const claimRoomCase = (token: string, id: string, body: { revision: number; operationId: string }) =>
  communityRequest<{ revision: number }>(`${ROOM_QUEUE_API}/${encodeURIComponent(id)}/claim`, token, "POST", body);

export interface CloseInput { result: RoomResult; disposition: RoomDisposition; internalNote: string; abusiveReportIds?: string[] }
export const closeRoomCase = (token: string, id: string, body: CloseInput & { revision: number; operationId: string }) =>
  communityRequest<unknown>(`${ROOM_QUEUE_API}/${encodeURIComponent(id)}/close`, token, "POST", body);

const mutePath = (handle: string) => `/moderation/members/${encodeURIComponent(handle)}/room-mute`;
export const setRoomMute = (token: string, handle: string, body: { duration: RoomMute; reason: string; operationId: string }) =>
  communityRequest<{ until: number }>(mutePath(handle), token, "PUT", body);
export const clearRoomMute = (token: string, handle: string, body: { reason: string; operationId: string }) =>
  communityRequest<unknown>(mutePath(handle), token, "DELETE", body);

/** 內容沒變的重送沿用同一個編號，伺服器才認得是同一次。 */
export function operations(make: () => string = () => crypto.randomUUID()) {
  let last = "", id = "";
  return (input: unknown): string => {
    const key = JSON.stringify(input);
    if (key !== last) { last = key; id = make(); }
    return id;
  };
}

/** 讀不到或做不成時，畫面要說哪一句（roomReview.error.*）。 */
export function roomModerationError(err: unknown, fallback: "load" | "action"): string {
  const code = err instanceof ApiError ? err.code : "";
  if (code === "room_report_not_found") return "missing";
  if (code === "age_verification_required") return "age";
  if (code === "agent_not_allowed") return "agent";
  if (code === "moderation_self_review") return "recused";
  if (code === "moderation_conflict") return "conflict";
  if (err instanceof ApiError && err.status === 403) return "forbidden";
  return fallback;
}

/** 期限是「剩多久」：頁面放著也要跟著走，逾時了才接手得到。 */
export function useMinute() {
  const now = ref(Date.now());
  const timer = setInterval(() => { now.value = Date.now(); }, 30_000);
  onBeforeUnmount(() => clearInterval(timer));
  return now;
}

const unit = (value: number, name: "day" | "hour" | "minute") =>
  new Intl.NumberFormat(i18n.global.locale.value, { style: "unit", unit: name, unitDisplay: "long" }).format(value);
export const muteLabel = (key: RoomMute): string => key.endsWith("d") ? unit(parseInt(key), "day") : unit(parseInt(key), "hour");
/** 期限還剩或超過多久：最多兩級（1 天 4 小時），不到一小時寫分鐘。 */
export function spanLabel(ms: number): string {
  const minutes = Math.max(1, Math.floor(Math.abs(ms) / 60_000));
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60);
  if (days) return [unit(days, "day"), ...(hours ? [unit(hours, "hour")] : [])].join(" ");
  return hours ? unit(hours, "hour") : unit(minutes, "minute");
}

export const muteOf = (disposition: RoomDisposition | null): RoomMute | null =>
  disposition && disposition !== "none" ? disposition.slice("room_mute_".length) as RoomMute : null;

export function caseCard(item: Pick<CaseBase, "cardId" | "cardNames">): string {
  const { t, locale } = i18n.global;
  const name = item.cardNames ? reportCardName(item.cardNames, String(locale.value)) : "";
  return name ? t("roomReview.card.named", { name }) : item.cardId ? t("roomReview.card.number", { id: item.cardId }) : t("roomReview.card.gone");
}
export const caseTarget = (item: Pick<CaseBase, "targetHandle" | "targetDisplayName">): string =>
  item.targetDisplayName || item.targetHandle || i18n.global.t("roomReview.accountGone");

/** 案件裡檢舉最多的原因；一樣多取最早的那一份。預填的結案理由照它寫。 */
export function mainReason(reports: readonly Pick<RoomCaseReport, "reason">[]): RoomReportReason {
  const counts = new Map<RoomReportReason, number>();
  for (const { reason } of reports) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "other";
}
