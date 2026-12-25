/**
 * 房間服務與計費伺服器之間的格式（docs studio/tasks/2026-12-25-mp-billing/room-service-api.md 6.2 版）。
 * 這裡只有簽章與兩邊格式的轉換；什麼時候送、收到後做什麼在 room.ts，規則在 stage 的 room-ai-rules.ts。
 */
import { ROOM_AI_REFUSALS, type RoomAiAnswer, type RoomAiFunding, type RoomAiOrder, type RoomAiRefusal, type RoomAiResultReport, type RoomRoster } from "../../stage/src/common/room-ai-rules";

const encoder = new TextEncoder();
const keyOf = (secret: string, use: "sign" | "verify") => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;
export const SIGNATURE = "Harbor-Signature";
/** 兩邊時鐘最多差幾秒。 */
const SKEW_SECONDS = 300;

export async function signBody(secret: string, raw: string, now: number): Promise<string> {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${hex(new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(secret, "sign"), encoder.encode(`${t}.${raw}`))))}`;
}
/** secrets：逗號隔開，換密鑰時新舊並存。沒設就一律不收。 */
export async function checkBody(secrets: string | undefined, header: string | null, raw: string, now: number): Promise<boolean> {
  const [, t, v1] = HEADER.exec(header ?? "") ?? [];
  if (!v1 || Math.abs(Math.floor(now / 1000) - Number(t)) > SKEW_SECONDS) return false;
  const signature = Uint8Array.from(v1.match(/../g)!, (b) => parseInt(b, 16));
  for (const secret of (secrets ?? "").split(",").map((s) => s.trim()).filter(Boolean)) if (await crypto.subtle.verify("HMAC", await keyOf(secret, "verify"), signature, encoder.encode(`${t}.${raw}`))) return true;
  return false;
}

/** 計費伺服器的回應。status 0：沒送到，或太久沒回。 */
export interface BillingReply { status: number; body: Record<string, unknown> }
export const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export interface WireRoster { roomId: string; revision: number; leaderTerm: number; ended: boolean; members: Array<{ memberId: string; accountNumId: number; status: string }> }
/** 引擎只認成員代號，帳號在這裡才換上。換不到的不寫：名單上沒有的人就當作不在，不能支付。 */
export const wireRoster = (roomId: string, { revision, leaderTerm, ended, members }: RoomRoster, accounts: ReadonlyMap<string, number>): WireRoster => ({
  roomId, revision, leaderTerm, ended,
  members: members.flatMap(({ memberId, status }) => { const accountNumId = accounts.get(memberId); return accountNumId === undefined ? [] : [{ memberId, accountNumId, status }]; }),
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
  return typeof revision === "number" && record(ai) && typeof ai.status === "string" ? { revision, status: ai.status } : undefined;
}
export function callAnswer(reply: BillingReply, now: number): RoomAiAnswer {
  const { status, body } = reply;
  const funding = fundingOf(body);
  if ((status === 200 || status === 202) && typeof body.callId === "string" && typeof body.status === "string") return { ok: true, callId: body.callId, reused: body.reused === true, sameInput: body.sameInput !== false, status: body.status, funding };
  if (status === 409 && (ROOM_AI_REFUSALS as readonly unknown[]).includes(body.reason)) {
    const at = typeof body.retryAt === "number" ? (body.retryAt < 1e12 ? body.retryAt * 1000 : body.retryAt) : typeof body.retryAt === "string" ? Date.parse(body.retryAt) : NaN;
    return { ok: false, reason: body.reason as RoomAiRefusal, ...(Number.isFinite(at) ? { retryAfterMs: Math.max(0, at - now) } : {}), funding };
  }
  return { ok: false, reason: isNotOpened(reply) ? "not_opened" : status === 400 ? "invalid" : "unreachable", funding };
}

/** 計費伺服器送來的一件事。欄位不對是 null。 */
export type BillingNotice =
  | { action: "funding"; funding: RoomAiFunding }
  | { action: "hold" | "release"; callId: string }
  | { action: "result"; report: RoomAiResultReport };
export function noticeOf(body: Record<string, unknown>): BillingNotice | null | "unknown" {
  const { action, callId } = body;
  if (action === "funding") { const funding = fundingOf(body); return funding ? { action, funding } : null; }
  if (action !== "hold" && action !== "release" && action !== "result") return "unknown";
  if (typeof callId !== "string" || !callId || callId.length > 128) return null;
  if (action !== "result") return { action, callId };
  const { ai, step, retryId, to, status, reasonCode, content, toolResult } = body;
  if (!record(ai) || typeof ai.id !== "string" || typeof step !== "string" || typeof status !== "string") return null;
  const ref = { context: ai.id, instance: typeof ai.instance === "string" ? ai.instance : "", source: typeof ai.source === "string" && ai.source ? ai.source : "card", step };
  return { action, report: { callId, ref, retryId: typeof retryId === "string" && retryId ? retryId : null, to, status, reasonCode, content, toolResult } };
}
