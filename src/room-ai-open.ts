/**
 * 房間 AI 的開局：建好房間後告訴計費伺服器這間房用哪張卡的哪一版、房主是誰。
 * 格式見 docs studio/tasks/2026-12-25-mp-billing/room-service-api.md「開局」。沒開成不影響房間，那間先當作沒有房間 AI。
 */
import { SIGNATURE, signBody } from "../shared/harbor-signature";
import { everyoneHas, gateMode, ROOM_AI_GATE_TTL_MS } from "./feature-gates";
import { bumpOp } from "./ops-metrics";
import type { RoomStub } from "./room-entry";
import { readActiveRoomCardVersion, roomAiOpening, roomDeclaresAi } from "./room-version";
import type { Env } from "./types";

const OPEN_MS = 5_000;
/** 這個站接了計費伺服器沒有。 */
export const roomAiReady = (env: Pick<Env, "ROOM_BILLING_URL" | "ROOM_BILLING_SECRET">): boolean => !!(env.ROOM_BILLING_URL && env.ROOM_BILLING_SECRET);

/**
 * declared：剛存好卡片時已經知道這張卡有沒有宣告；補開的不知道，從快照讀。
 * 回 true 才是開成了。同一間重複開沒關係，計費伺服器認得出是同一間。
 */
export async function openRoomAi(env: Env, roomId: string, room: Pick<RoomStub, "aiRoster" | "aiOpened" | "aiHostKey">, language: string, declared?: boolean): Promise<boolean> {
  const { ROOM_BILLING_URL: base, ROOM_BILLING_SECRET: secret } = env;
  if (!base || !secret || declared === false) return false;
  let outcome: "success" | "denied" | "error" = "error";
  try {
    // 依房間原開房者判斷 room_ai 開關；關掉或分組未開時絕不叫 aiRoster()，免得預先廣播 pay 讓頁面顯示支付面板
    const gate = await gateMode(env.DB, "room_ai", Date.now(), ROOM_AI_GATE_TTL_MS);
    if (gate.mode === "off") { outcome = "denied"; return false; }
    if (gate.mode === "group") {
      const hostKey = await room.aiHostKey?.();
      if (!hostKey || !(await everyoneHas(env.DB, "room_ai", [hostKey], ROOM_AI_GATE_TTL_MS))) { outcome = "denied"; return false; }
    }
    const row = await readActiveRoomCardVersion(env.DB, roomId);
    if (!row) return false;
    let version: { versionId: string; workId?: string; expectedRevisionHash?: string };
    if (row.pinned_role_id === row.source_role_id) {
      // 原卡可原地改稿。首次與補開都用建房快照，缺雜湊不能讓計費端改鎖現在的內容。
      const saved = await roomAiOpening(env, row);
      if (!(declared ?? saved.roomSupported ?? saved.hostPay) || !saved.expectedRevisionHash) {
        outcome = "denied";
        return false;
      }
      version = {
        versionId: saved.versionId,
        ...(saved.workId ? { workId: saved.workId } : {}),
        expectedRevisionHash: saved.expectedRevisionHash,
      };
    } else {
      // 核准版沿用既有上架紀錄，不回退到原卡。
      if (!(declared ?? await roomDeclaresAi(env, row))) { outcome = "denied"; return false; }
      const listed = await env.DB.prepare("SELECT work_id FROM hosting_versions WHERE card_id = ? AND provider = ? AND hosted_revision_id = ? ORDER BY created_at DESC LIMIT 1")
        .bind(row.card_id, row.provider, row.pinned_role_id).first<{ work_id: string }>();
      if (!listed) { outcome = "denied"; return false; }
      version = { workId: listed.work_id, versionId: row.pinned_role_id };
    }
    // 名單最後才拿：拿的時候版次就往前走了
    const asked = await room.aiRoster();
    if (!asked) { outcome = "denied"; return false; }
    const raw = JSON.stringify({
      action: "open", ...asked.roster, ...version, language, host: asked.host, extensions: JSON.parse(row.extensions_json),
      ...(asked.keepDays && asked.keepDays > 0 ? { keepDays: asked.keepDays } : {}),
    });
    const response = await fetch(`${base.replace(/\/$/, "")}/open`, { method: "POST", headers: { "Content-Type": "application/json", [SIGNATURE]: await signBody(secret, raw, Date.now()) }, body: raw, signal: AbortSignal.timeout(OPEN_MS) });
    if (!response.ok) { if (response.status < 500) outcome = "denied"; await response.body?.cancel(); return false; }
    const opened = await room.aiOpened(await response.json());
    if (opened) outcome = "success";
    return opened;
  } catch (e) {
    console.error("room_ai_open_failed", { kind: e instanceof Error ? e.name : "unknown" });
    return false;
  } finally {
    await bumpOp(env.DB, "room_entry", "ai_open", outcome).catch(() => undefined);
  }
}
