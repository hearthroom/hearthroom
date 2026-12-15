import { ApiError } from "./api";
import { communityRequest } from "./community";
import { COMMUNITY_API } from "./config";
import { currentProvider } from "./provider";
import { contentLang } from "./i18n";
import { displayName } from "./display-name";
import type { CommunityCard } from "./types";
import type { CardReportReason, CardReportResult } from "../../../shared/card-reports";

export function reportQueueQuery(query: import("vue-router").LocationQuery) {
  return { q:query.reportQ, tab:query.reportTab, reason:query.reportReason, sort:query.reportSort, offset:query.reportOffset };
}

export const REPORT_QUEUE_API = "/moderation/card-reports";
export const REPORTS_PATH = "/mine/reports";
export type ReportReceipt = { id: string; createdAt: number; reason: CardReportReason };
export type ReportOptions = { versionToken: string; reasons: CardReportReason[]; reported: ReportReceipt[] };
export type MyReport = ReportReceipt & {
  cardId: number; names: Record<string, string>; result: CardReportResult | null; closedAt: number | null; message: string | null;
};
export type ReportGroup = {
  id: string; cardId: number; names: Record<string, string>; artwork: string; coverSensitive: boolean; count: number; players: number;
  reasons: { reason: CardReportReason; count: number }[];
  formerHandler:boolean; canTakeOver: boolean; priority: boolean; restricted: boolean; assigned: boolean; mine: boolean; assignee: string | null; revision: number;
  createdAt: number; dueAt: number; claimedAt: number | null; closedAt: number | null;
  result: CardReportResult | null; disposition: string | null;
};
export type ReportDetail = Omit<ReportGroup, "reasons"> & {
  content?: { names: Record<string,string>; summaries: Record<string,string>; tags: string[]; welcome: string } | null;
  reports: (ReportReceipt & { reporterCode: string; note: string; dueAt: number })[];
  actions: string[]; hasNext: boolean; internalNote: string | null; message: string | null;
};
export type ReportStats = { mine: number; closedTotal: number; pending: number; priority: number; dueSoon: number; overdue: number; closed: number; medianMs: number | null };

export function reportCardName(names: Record<string, string>, locale: string) {
  const lang = contentLang(locale);
  return displayName(names[lang] || names[locale] || names["zh-Hant"] || names.zh || Object.values(names).find(Boolean) || "", locale);
}

export function reportTarget(card: CommunityCard | null | undefined) {
  return card && (card.audience === "public" || card.audience === "link") ? String(card.num ?? card.id) : "";
}

export const reportOptions = (cardId: string, token?: string | null) =>
  communityRequest<ReportOptions>(`/cards/${encodeURIComponent(cardId)}/reports`, token);
export const sendCardReport = (cardId: string, token: string, body: { reason: CardReportReason; note: string; versionToken: string; operationId: string }) =>
  communityRequest<ReportReceipt>(`/cards/${encodeURIComponent(cardId)}/reports`, token, "POST", body, AbortSignal.timeout(8000));

export function reportErrorKey(error: unknown, fallback = "failed") {
  if (!(error instanceof ApiError)) return "cardReports." + fallback;
  if (error.code === "age_verification_required") return "moderation.error.age_verification_required";
  const keys: Record<string, string> = {
    card_report_duplicate: "duplicate", card_report_rate_limited: "rateLimited",
    card_report_card_changed: "changed", card_report_unavailable: "unavailable",
    card_report_own_card: "unavailable", card_report_note_required: "noteRequired",
    card_report_reason_unavailable: "reasonUnavailable", card_report_claim_conflict: "claimConflict",
    card_report_close_conflict: "closeConflict", card_report_export_range: "exportRange",
    adult_content: "unavailable",
  };
  return "cardReports." + (keys[error.code] ?? fallback);
}

export async function exportCardReports(token: string, body: { from: number; to: number; includeCode: boolean }) {
  const res = await fetch(COMMUNITY_API + REPORT_QUEUE_API + "/export", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Provider": currentProvider() },
    body: JSON.stringify(body), cache: "no-store", redirect: "error",
  });
  if (!res.ok) throw new ApiError(res.status, "", (await res.json().catch(() => null))?.error);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = "card-reports.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
