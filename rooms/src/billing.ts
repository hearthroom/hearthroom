/**
 * 房間服務與計費伺服器之間的格式（docs studio/tasks/2026-12-25-mp-billing/room-service-api.md 6.2 版）。
 * 這裡只有簽章與兩邊格式的轉換；什麼時候送、收到後做什麼在 room.ts，規則在 stage 的 room-ai-rules.ts。
 */
import { roomAudience, type RoomAudience } from "../../stage/src/common/room";
import { ROOM_AI_REFUSALS, type RoomAiAnswer, type RoomAiFunding, type RoomAiOrder, type RoomAiRefusal, type RoomAiResultReport, type RoomRoster } from "../../stage/src/common/room-ai-rules";

/** 計費伺服器的回應。status 0：沒送到，或太久沒回。 */
export interface BillingReply { status: number; body: Record<string, unknown> }
export const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export interface WireRoster { roomId: string; revision: number; leaderTerm: number; ended: boolean; roundEnded?: boolean; sleeping?: boolean; sleepCount?: number; members: Array<{ memberId: string; accountNumId: number; status: string; offlineSince?: string }> }
/** 引擎只認成員代號，帳號在這裡才換上。換不到的不寫：名單上沒有的人就當作不在，不能支付。一般房不帶 sleeping 與 sleepCount。 */
export const wireRoster = (roomId: string, { revision, leaderTerm, ended, roundEnded, sleeping, sleepCount, members }: RoomRoster, accounts: ReadonlyMap<string, number>): WireRoster => ({
  roomId, revision, leaderTerm, ended,
  ...(roundEnded && !ended ? { roundEnded: true } : {}),
  ...(sleeping !== undefined ? { sleeping } : {}),
  ...(sleepCount !== undefined ? { sleepCount } : {}),
  members: members.flatMap(({ memberId, status, offlineSince }) => {
    const accountNumId = accounts.get(memberId);
    if (accountNumId === undefined) return [];
    return [{ memberId, accountNumId, status, ...(!ended && status === "offline" && typeof offlineSince === "number" ? { offlineSince: new Date(offlineSince).toISOString() } : {}) }];
  }),
});

type Call = Extract<RoomAiOrder, { act: "call" }>;
export function callBody(order: Call, roster: WireRoster, accounts: ReadonlyMap<string, number>) {
  const { context, instance, source, step, to, vars, worldbooks, tool, label, messages } = order.call;
  const by = order.by === null ? undefined : accounts.get(order.by);
  return {
    action: "call", ...roster,
    // 卡片自動重問的沒有「誰要的」；換不到帳號的也不能說是本人要的
    ...(by === undefined ? {} : { by }),
    ai: { id: context, ...(instance ? { instance } : {}), source }, step,
    ...(order.retryId === null ? {} : { retryId: order.retryId, byConfirmed: order.byConfirmed && by !== undefined }),
    vars, ...(worldbooks ? { worldbooks } : {}), ...(tool ? { tool } : {}), ...(label ? { label } : {}), ...(messages ? { messages } : {}),
    to, unwatchedSeconds: order.unwatchedSeconds, idleSeconds: order.idleSeconds,
  };
}

const errorOf = ({ body }: BillingReply): string => (typeof body.error === "string" ? body.error : record(body.error) && typeof body.error.code === "string" ? body.error.code : typeof body.code === "string" ? body.code : "");
/** 名單太舊或跟他手上的對不上：換新的版次再送一次。 */
export const isStale = (reply: BillingReply): boolean => reply.status === 409 && ["room_report_stale", "room_report_conflict"].includes(errorOf(reply));
export const isNotOpened = (reply: BillingReply): boolean => reply.status === 404 && errorOf(reply) === "room_not_opened";

export function fundingOf(body: Record<string, unknown>): RoomAiFunding | undefined {
  const { revision, ai } = body;
  const pay = payOf(body);
  return typeof revision === "number" && record(ai) && typeof ai.status === "string" ? { revision, status: ai.status, ...(pay ? { payers: pay.payers } : {}) } : undefined;
}
/** 現在由哪幾個成員支付；沒有帶或格式不對是 undefined。 */
export interface RoomPay { revision: number; mode: string | null; payers: string[] }
export function payOf(body: Record<string, unknown>): RoomPay | undefined {
  const { revision, funding } = body;
  if (!Number.isSafeInteger(revision) || funding === undefined || !(funding === null || record(funding))) return undefined;
  const payers = funding && Array.isArray(funding.payers) ? funding.payers.flatMap((p) => (typeof p === "string" ? [p] : [])) : [];
  return { revision: revision as number, mode: funding && typeof funding.mode === "string" ? funding.mode : null, payers };
}
/** 只有計費端明確回傳同一次受理的兩個欄位，才能轉送草稿。 */
function attempt(body: Record<string, unknown>): { attemptId: string; to: RoomAudience } | null {
  const { attemptId, to } = body;
  if (typeof attemptId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(attemptId)) return null;
  try { return { attemptId, to: roomAudience(to) }; } catch { return null; }
}

export function callAnswer(reply: BillingReply, now: number): RoomAiAnswer {
  const { status, body } = reply;
  const funding = fundingOf(body);
  if ((status === 200 || status === 202) && typeof body.callId === "string" && typeof body.status === "string") return { ok: true, callId: body.callId, ...attempt(body), reused: body.reused === true, sameInput: body.sameInput !== false, status: body.status, funding };
  if (status === 409 && (ROOM_AI_REFUSALS as readonly unknown[]).includes(body.reason)) {
    const at = typeof body.retryAt === "number" ? (body.retryAt < 1e12 ? body.retryAt * 1000 : body.retryAt) : typeof body.retryAt === "string" ? Date.parse(body.retryAt) : NaN;
    return { ok: false, reason: body.reason as RoomAiRefusal, ...(Number.isFinite(at) ? { retryAfterMs: Math.max(0, at - now) } : {}), funding };
  }
  return { ok: false, reason: isNotOpened(reply) ? "not_opened" : status === 400 ? "invalid" : "unreachable", funding };
}

/** 對方超過 32 KB 就不再送，留一倍。 */
const PROGRESS_MAX = 65_536;
/** 計費伺服器送來的一件事。欄位不對是 null。 */
export type BillingNotice =
  | { action: "funding"; funding: RoomAiFunding }
  | { action: "hold" | "release"; callId: string }
  /** 正在寫的到目前為止的全部正文。 */
  | { action: "progress"; callId: string; attemptId: string; to: RoomAudience; text: string }
  | { action: "result"; report: RoomAiResultReport };
export function noticeOf(body: Record<string, unknown>): BillingNotice | null | "unknown" {
  const { action, callId } = body;
  if (action === "funding") { const funding = fundingOf(body); return funding ? { action, funding } : null; }
  if (action !== "hold" && action !== "release" && action !== "progress" && action !== "result") return "unknown";
  if (typeof callId !== "string" || !callId || callId.length > 128) return null;
  if (action === "progress") {
    const accepted = attempt(body);
    return accepted && typeof body.text === "string" && body.text.length <= PROGRESS_MAX ? { action, callId, ...accepted, text: body.text } : null;
  }
  if (action !== "result") return { action, callId };
  const accepted = attempt(body);
  if (body.attemptId !== undefined && !accepted) return null;
  const { ai, step, retryId, to, status, reasonCode, content, toolResult } = body;
  if (!record(ai) || typeof ai.id !== "string" || typeof step !== "string" || typeof status !== "string") return null;
  const ref = { context: ai.id, instance: typeof ai.instance === "string" ? ai.instance : "", source: typeof ai.source === "string" && ai.source ? ai.source : "card", step };
  return { action, report: { callId, ref, retryId: typeof retryId === "string" && retryId ? retryId : null, to, ...accepted, status, reasonCode, content, toolResult } };
}
