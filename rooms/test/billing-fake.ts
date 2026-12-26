/**
 * 假的計費伺服器，說的是真的格式：簽章、網址、每一欄都照契約 6.2 版驗，多送、少送都拒絕。
 * 要不要算、怎麼算沿用本機假房間那一份（stage 的 room-ai-local.ts）。
 */
import { env, SELF } from "cloudflare:test";
import { vi } from "vitest";
import { LocalRoomBilling, type LocalRoomAi, type LocalRoomAiLimits, type LocalRoomAiRecord, type LocalRoomAiRefuse } from "../../stage/src/common/room-ai-local";
import type { RoomAiStatus } from "../../stage/src/common/room-ai";
import type { RoomAiAnswer, RoomAiOrder } from "../../stage/src/common/room-ai-rules";
import { checkBody, signBody } from "../../shared/harbor-signature";
import type { WireRoster } from "../src/billing";
import type { Env } from "../src/room";
import { outside } from "./worker";

export const secrets = env as unknown as Required<Pick<Env, "BILLING_SECRET" | "BILLING_INBOUND_SECRETS">>;
type Wire = Record<string, unknown>;
export type Sent = { path: string; body: Wire & WireRoster };
const ROSTER = ["action", "roomId", "revision", "leaderTerm", "ended", "members"];
const ROSTER_MAY = ["sleeping", "sleepCount", "roundEnded"];
const CALL = [...ROSTER, "ai", "step", "vars", "to", "unwatchedSeconds", "idleSeconds"];
const CALL_MAY = [...ROSTER_MAY, "by", "byConfirmed", "retryId", "worldbooks", "tool", "label", "messages"];
const fits = (body: Wire, must: string[], may: string[] = []) => must.every((k) => k in body) && Object.keys(body).every((k) => must.includes(k) || may.includes(k));
const whole = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const goodRoster = (b: Wire & WireRoster) => {
  const hasSleep = "sleeping" in b || "sleepCount" in b;
  const sleepOk = !hasSleep || (typeof b.sleeping === "boolean" && whole(b.sleepCount));
  return sleepOk && whole(b.revision) && b.revision > 0 && whole(b.leaderTerm) && typeof b.ended === "boolean"
    && (b.roundEnded === undefined || typeof b.roundEnded === "boolean")
    && b.members.every((m) => fits(m as unknown as Wire, ["memberId", "accountNumId", "status"], ["offlineSince"]) && whole(m.accountNumId) && ["present", "offline", "left", "removed"].includes(m.status)
      && (m.offlineSince === undefined || (m.status === "offline" && typeof m.offlineSince === "string" && Number.isFinite(Date.parse(m.offlineSince)))))
    && new Set(b.members.map((m) => m.accountNumId)).size === b.members.length;
};

/** 執行環境不讓一個物件去中止另一個物件開的訊號；這裡只是同一個程式裡互相通知，用普通的就好。 */
class PlainAbort {
  private heard: Array<() => void> = [];
  signal = { aborted: false, addEventListener: (_: string, fn: () => void) => { this.heard.push(fn); }, removeEventListener: (_: string, fn: () => void) => { this.heard = this.heard.filter((f) => f !== fn); } };
  abort() { if (this.signal.aborted) return; this.signal.aborted = true; for (const fn of this.heard) fn(); }
}

/** 簽好章送到房間服務的 /billing。 */
export const notify = async (body: Wire, header?: string) => { const raw = JSON.stringify(body); return SELF.fetch("https://rooms.test/billing", { method: "POST", headers: { "Harbor-Signature": header ?? await signBody(secrets.BILLING_INBOUND_SECRETS.split(",")[0], raw, Date.now()) }, body: raw }); };

export function fakeBilling(write: LocalRoomAi, touched: () => void = () => {}, nameOf: (accountNumId: number) => string = String) {
  vi.stubGlobal("AbortController", PlainAbort);
  const limits: LocalRoomAiLimits = { unwatchedSeconds: 600, replies: 200 };
  const calls: LocalRoomAiRecord[] = [];
  const refusals: LocalRoomAiRefuse[] = [];
  const stopReasons: Array<{ roomId: string; reason: string; sleepCount: number }> = [];
  const rooms = new Map<string, { billing: LocalRoomBilling; roster: WireRoster; keepDays: number; sleepCount: number; sleeping: boolean }>();
  const sent: Sent[] = [];
  const problems: string[] = [];
  let n = 0;
  let inFlight = 0;
  /** 要改回應的測試用：回 null 就照常。 */
  const rig: { reply: ((sent: Sent) => Response | Promise<Response | null> | null) | null } = { reply: null };
  const during = async <T>(work: Promise<T>) => { inFlight += 1; try { return await work; } finally { inFlight -= 1; touched(); } };
  const tell = async (body: Wire) => during((async () => { const r = await notify(body); if (r.status !== 200) problems.push(`${String(body.action)} ${r.status}`); return r.json<Wire>(); })());
  const state = (room: { billing: LocalRoomBilling }) => { const { revision, status } = room.billing.funding(); return { revision, ai: { status }, funding: status === "ready" ? { mode: "host", payers: [room.billing.payer].filter(Boolean) } : null }; };
  const refused = (error: string, status: number, more: Wire = {}) => Response.json({ error, ...more }, { status });

  outside.billing = (url, init) => during((async () => {
    const raw = init.body as string;
    const path = /\/open\/v1\/hosting\/rooms\/(\w+)$/.exec(url)?.[1] ?? "";
    if (!(await checkBody(secrets.BILLING_SECRET, new Headers(init.headers).get("Harbor-Signature"), raw, Date.now()))) { problems.push("signature"); return refused("unauthorized", 401); }
    const body = JSON.parse(raw) as Sent["body"];
    const message = { path, body };
    sent.push(message);
    const rigged = await rig.reply?.(message);
    if (rigged) return rigged;
    const ok = body.action === path && goodRoster(body) && (path === "members" ? fits(body, ROSTER, ROSTER_MAY) : path === "stop" ? fits(body, [...ROSTER, "callId"], ROSTER_MAY) : path === "call" && fits(body, CALL, CALL_MAY) && whole(body.unwatchedSeconds) && whole(body.idleSeconds));
    if (!ok) { problems.push(`${path} ${raw.slice(0, 300)}`); return refused("invalid_request", 400); }
    const room = rooms.get(body.roomId);
    if (!room) return refused("room_not_opened", 404);
    const hasSleep = "sleeping" in body || "sleepCount" in body;
    if (room.keepDays === 0 && hasSleep) { problems.push(`unexpected sleep fields on normal room: ${raw.slice(0, 200)}`); return refused("invalid_request", 400); }
    if (body.revision < room.roster.revision) return refused("room_report_stale", 409);
    const rosterKeys = [...ROSTER, ...ROSTER_MAY.filter((key) => key in body)];
    const { action: _a, ...roster } = Object.fromEntries(rosterKeys.map((k) => [k, body[k]])) as unknown as WireRoster & { action: string };
    const nextSleepCount = hasSleep ? (body.sleepCount as number) : room.sleepCount;
    if (nextSleepCount < room.sleepCount) return refused("room_report_conflict", 409);
    if (body.leaderTerm < room.roster.leaderTerm || (room.roster.ended && !body.ended) || (body.revision === room.roster.revision && JSON.stringify(roster) !== JSON.stringify(room.roster))) return refused("room_report_conflict", 409);
    if (nextSleepCount > room.sleepCount) {
      room.sleepCount = nextSleepCount;
      if (room.billing.payer || room.billing.funding().status === "ready") {
        room.billing.payer = null;
        room.billing.setStatus("needs_payer");
        stopReasons.push({ roomId: body.roomId, reason: "room_asleep", sleepCount: nextSleepCount });
      }
    }
    room.sleeping = hasSleep ? Boolean(body.sleeping) : false;
    room.roster = roster;
    if (path === "members") return Response.json(state(room));
    if (path === "stop") { room.billing.stop(body.callId as string); return Response.json(state(room)); }
    const { ai, step, by, byConfirmed, retryId = null, to, unwatchedSeconds, idleSeconds, vars, worldbooks, tool, label, messages } = body as unknown as Wire & { ai: { id: string; instance?: string; source: string } };
    const member = roster.members.find((m) => m.accountNumId === by)?.memberId ?? null;
    if (by !== undefined && !member) return refused("room_call_refused", 409, { reason: "member_unavailable", ...state(room) });
    const id = retryId as string | null;
    const order = { act: "call", call: { context: ai.id, instance: ai.instance ?? "", source: ai.source, step, retry: id === null ? null : id[0] === "m" ? Number(id.slice(1)) : id.slice(1), to, vars, ...(worldbooks ? { worldbooks } : {}), ...(tool ? { tool } : {}), ...(label ? { label } : {}), ...(messages ? { messages } : {}) }, retryId: id, by: member, byConfirmed: byConfirmed === true, unwatchedSeconds, idleSeconds } as unknown as Extract<RoomAiOrder, { act: "call" }>;
    const { roomId } = body;
    const answer: RoomAiAnswer = room.billing.call(order, {
      hold(callId) { void tell({ action: "hold", roomId, callId, bytes: 262_144 }); return true; },
      progress(callId, text, attemptId, to) { void tell({ action: "progress", roomId, callId, attemptId, to, text }); },
      result({ callId, attemptId, ref, retryId: retry, to: back, status, content, toolResult, reasonCode }) { void tell({ action: "result", roomId, callId, attemptId, ai: { id: ref.context, instance: ref.instance, source: ref.source }, step: ref.step, retryId: retry, to: back, status, reasonCode: reasonCode ?? "", content, toolResult }); },
    });
    if (!answer.ok) return refused("room_call_refused", 409, { reason: answer.reason, ...(answer.retryAfterMs === undefined ? {} : { retryAt: Date.now() + answer.retryAfterMs }), ...state(room) });
    const { callId, attemptId, to: audience, reused, sameInput, status } = answer;
    return Response.json({ callId, attemptId, to: audience, reused, ...(reused ? { sameInput } : {}), status, ...state(room) }, { status: reused ? 200 : 202 });
  })());

  return {
    limits, calls, refusals, sent, problems, rig, stopReasons, busy: () => inFlight > 0,
    /** 主站開局。 */
    open(roster: WireRoster, keepDays = 0): Wire {
      if (!goodRoster(roster as never)) problems.push("open");
      if (keepDays === 0 && ("sleeping" in roster || "sleepCount" in roster)) problems.push("open unexpected sleep fields");
      const room = { billing: new LocalRoomBilling(write, limits, () => Date.now(), () => `${n += 1}`, (r) => { const num = room.roster.members.find((m) => m.memberId === r.by)?.accountNumId; calls.push({ ...r, by: num === undefined ? null : nameOf(num) }); }, refusals), roster, keepDays, sleepCount: roster.sleepCount ?? 0, sleeping: roster.sleeping === true };
      rooms.set(roster.roomId, room);
      return state(room);
    },
    startFunding(roomId: string, memberId: string): { ok: true } | { ok: false; error: string } {
      const room = rooms.get(roomId);
      if (!room || room.sleeping) return { ok: false, error: "room_funding_not_ready" };
      room.billing.payer = memberId;
      room.billing.setStatus("ready");
      void tell({ action: "funding", roomId, ...state(room) });
      return { ok: true };
    },
    setStatus(roomId: string, status: RoomAiStatus) { const room = rooms.get(roomId)!; room.billing.setStatus(status); void tell({ action: "funding", roomId, ...state(room) }); },
    setPayer(roomId: string, memberId: string | null) { const room = rooms.get(roomId)!; room.billing.setPayer(memberId); void tell({ action: "funding", roomId, ...state(room) }); },
    stop() { outside.billing = null; vi.unstubAllGlobals(); },
  };
}
