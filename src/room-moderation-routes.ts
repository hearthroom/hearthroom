import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { conflictOnDuplicate } from "./comment-moderation";
import { HANDLE_RE } from "./members";
import { operationOf } from "./moderation";
import { bumpOp } from "./ops-metrics";
import {
  claimRoomReportGroup,
  clearRoomMute,
  closeRoomReportGroup,
  getRoomReportDetail,
  isRoomDisposition,
  isRoomMuteDuration,
  listRoomReportQueue,
  setRoomMute,
  type RoomReportResult,
} from "./room-moderation";
import {
  DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS,
  readRoomTextRulesSnapshot,
  writeRoomTextRulesSettings,
} from "./room-text-rules";
import {
  DEFAULT_ROOM_ALERT_THRESHOLDS,
  readRoomAlertFiringState,
  readRoomAlertThresholds,
  writeRoomAlertThresholds,
} from "./room-alerts";
import { communityAdmin, humanOnly, staff } from "./staff";
import { HttpError, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;

/**
 * Human-reviewer room-report moderation routes (`/v1/moderation/room-reports*` and `/v1/moderation/members/:handle/room-mute`).
 * Strictly `humanOnly` (AI review agents get `403 agent_not_allowed` and never read private room dialogues).
 */
export const roomModerationRoutes = new Hono<{ Bindings: Env }>();

for (const path of ["/v1/moderation/room-reports", "/v1/moderation/room-reports/*", "/v1/moderation/members/:handle/room-mute", "/v1/moderation/room-text-rules", "/v1/moderation/room-alerts"]) {
  roomModerationRoutes.use(path, async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  roomModerationRoutes.use(path, bodyLimit({
    maxSize: 16_384,
    onError: (c) => c.json({ error: "payload_too_large" }, 413),
  }));
}

async function jsonBody(c: Ctx): Promise<Record<string, unknown>> {
  const value: unknown = await c.req.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "invalid_arguments");
  }
  return value as Record<string, unknown>;
}

function requiredReason(v: unknown, maxLen = 2000): string {
  if (typeof v !== "string") throw new HttpError(400, "moderation_reason_required");
  const trimmed = v.trim();
  if (!trimmed || Array.from(trimmed).length > maxLen) throw new HttpError(400, "moderation_reason_required");
  return trimmed;
}

async function targetMemberIdOf(c: Ctx): Promise<string> {
  // Public memberByHandle omits QA accounts. Room moderation applies its own actor/target scope.
  const handle = (c.req.param("handle") ?? "").replace(/^@/, "").toLowerCase();
  const id = HANDLE_RE.test(handle)
    ? await c.env.DB.prepare("SELECT id FROM members WHERE handle = ?").bind(handle).first<string>("id")
    : null;
  if (!id) throw new HttpError(404, "community_member_missing");
  const fenced = await c.env.DB.prepare("SELECT 1 FROM legacy_account_fence WHERE member_id = ?").bind(id).first();
  if (fenced) throw new HttpError(404, "community_member_missing");
  return id;
}

roomModerationRoutes.get("/v1/moderation/room-reports", async (c) => {
  let outcome: "success" | "denied" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    const tab = (c.req.query("tab") ?? "open") as "open" | "closed" | "all";
    if (tab !== "open" && tab !== "closed" && tab !== "all") throw new HttpError(400, "invalid_arguments");
    const rawQ = c.req.query("q");
    if (rawQ !== undefined && rawQ.length > 100) throw new HttpError(400, "invalid_arguments");
    const q = (rawQ ?? "").trim();
    if (tab === "all" && !q) throw new HttpError(400, "invalid_arguments");
    const offset = Number(c.req.query("offset") ?? 0);
    const limit = c.req.query("limit") !== undefined ? Number(c.req.query("limit")) : undefined;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 30_000) throw new HttpError(400, "invalid_arguments");
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)) throw new HttpError(400, "invalid_arguments");
    const out = await listRoomReportQueue(c.env.DB, s.member.id, { tab, q: q || undefined, offset, limit, now: Date.now() });
    outcome = "success";
    return c.json(out);
  } catch (err) {
    outcome = err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    await bumpOp(c.env.DB, "room_moderation", "queue", outcome).catch(() => undefined);
  }
});

roomModerationRoutes.get("/v1/moderation/room-reports/:groupId", async (c) => {
  let outcome: "success" | "denied" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    const offset = Number(c.req.query("offset") ?? 0);
    const limit = c.req.query("limit") !== undefined ? Number(c.req.query("limit")) : undefined;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 30_000) throw new HttpError(400, "invalid_arguments");
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)) throw new HttpError(400, "invalid_arguments");
    const detail = await getRoomReportDetail(c.env.DB, {
      groupId: c.req.param("groupId"),
      actorId: s.member.id,
      offset,
      limit,
      now: Date.now(),
    });
    outcome = "success";
    return c.json(detail);
  } catch (err) {
    outcome = err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    await bumpOp(c.env.DB, "room_moderation", "view", outcome).catch(() => undefined);
  }
});

roomModerationRoutes.post("/v1/moderation/room-reports/:groupId/claim", async (c) => {
  let outcome: "success" | "denied" | "conflict" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    const b = await jsonBody(c);
    if (typeof b.revision !== "number" || !Number.isSafeInteger(b.revision) || b.revision < 0) {
      throw new HttpError(400, "invalid_arguments");
    }
    const res = await claimRoomReportGroup(c.env.DB, {
      groupId: c.req.param("groupId"),
      actorId: s.member.id,
      revision: b.revision,
      operationId: operationOf(b.operationId),
      now: Date.now(),
    });
    outcome = "success";
    return c.json(res);
  } catch (err) {
    outcome = err instanceof HttpError && err.status === 409 ? "conflict" : err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    await bumpOp(c.env.DB, "room_moderation", "claim", outcome).catch(() => undefined);
  }
});

roomModerationRoutes.post("/v1/moderation/room-reports/:groupId/close", async (c) => {
  let outcome: "success" | "denied" | "conflict" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    const b = await jsonBody(c);
    const result = b.result as RoomReportResult;
    if (result !== "upheld" && result !== "dismissed") throw new HttpError(400, "invalid_arguments");
    if (!isRoomDisposition(b.disposition)) throw new HttpError(400, "invalid_arguments");
    if (typeof b.revision !== "number" || !Number.isSafeInteger(b.revision) || b.revision < 0) {
      throw new HttpError(400, "invalid_arguments");
    }
    const internalNote = requiredReason(b.internalNote);
    let abusiveReportIds: string[] | undefined;
    if (b.abusiveReportIds !== undefined) {
      if (!Array.isArray(b.abusiveReportIds) || b.abusiveReportIds.some((x) => typeof x !== "string")) {
        throw new HttpError(400, "invalid_arguments");
      }
      abusiveReportIds = b.abusiveReportIds as string[];
    }
    const res = await closeRoomReportGroup(c.env.DB, {
      groupId: c.req.param("groupId"),
      actorId: s.member.id,
      result,
      disposition: b.disposition,
      internalNote,
      abusiveReportIds,
      revision: b.revision,
      operationId: operationOf(b.operationId),
      checkCommunityAdmin: () => communityAdmin(c),
      now: Date.now(),
    });
    outcome = "success";
    return c.json(res);
  } catch (err) {
    outcome = err instanceof HttpError && err.status === 409 ? "conflict" : err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    await bumpOp(c.env.DB, "room_moderation", "close", outcome).catch(() => undefined);
  }
});

roomModerationRoutes.put("/v1/moderation/members/:handle/room-mute", async (c) => {
  let outcome: "success" | "denied" | "conflict" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    const b = await jsonBody(c);
    if (!isRoomMuteDuration(b.duration)) throw new HttpError(400, "invalid_arguments");
    const res = await setRoomMute(c.env.DB, {
      memberId: await targetMemberIdOf(c),
      duration: b.duration,
      reason: requiredReason(b.reason),
      actorId: s.member.id,
      operationId: operationOf(b.operationId),
      checkCommunityAdmin: () => communityAdmin(c),
      now: Date.now(),
    });
    outcome = "success";
    return c.json(res);
  } catch (err) {
    outcome = err instanceof HttpError && err.status === 409 ? "conflict" : err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    if (outcome !== "success") await bumpOp(c.env.DB, "room_moderation", "mute", outcome).catch(() => undefined);
  }
});

roomModerationRoutes.delete("/v1/moderation/members/:handle/room-mute", async (c) => {
  let outcome: "success" | "denied" | "conflict" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    const b = await jsonBody(c);
    const res = await clearRoomMute(c.env.DB, {
      memberId: await targetMemberIdOf(c),
      reason: requiredReason(b.reason),
      actorId: s.member.id,
      operationId: operationOf(b.operationId),
      checkCommunityAdmin: () => communityAdmin(c),
      now: Date.now(),
    });
    outcome = "success";
    return c.json(res);
  } catch (err) {
    outcome = err instanceof HttpError && err.status === 409 ? "conflict" : err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    if (outcome !== "success") await bumpOp(c.env.DB, "room_moderation", "unmute", outcome).catch(() => undefined);
  }
});

roomModerationRoutes.get("/v1/moderation/room-text-rules", async (c) => {
  const s = await staff(c);
  humanOnly(s.agent);
  const [snapRes, canEdit] = await Promise.all([
    readRoomTextRulesSnapshot(c.env.DB),
    communityAdmin(c),
  ]);
  return c.json({
    settings: snapRes.settings,
    defaults: DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS,
    version: snapRes.version,
    digest: snapRes.snapshot?.digest ?? null,
    activeWordCount: snapRes.snapshot?.rules.words.length ?? 0,
    excludedWordCount: snapRes.settings.roomTextExcludedKeywords.length,
    canEdit,
  });
});

roomModerationRoutes.put("/v1/moderation/room-text-rules", async (c) => {
  let ok = false;
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    if (!(await communityAdmin(c))) throw new HttpError(403, "community_admin_required");
    const b = await jsonBody(c);
    const patch = b.settings;
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      throw new HttpError(400, "invalid_arguments");
    }
    const operationId = operationOf(b.operationId);
    await conflictOnDuplicate(() =>
      writeRoomTextRulesSettings(
        c.env.DB,
        patch as Record<string, unknown>,
        { memberId: s.member.id, kind: "human" },
        operationId,
        Date.now(),
      ),
    );
    const snapRes = await readRoomTextRulesSnapshot(c.env.DB);
    ok = true;
    return c.json({
      settings: snapRes.settings,
      defaults: DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS,
      version: snapRes.version,
      digest: snapRes.snapshot?.digest ?? null,
      activeWordCount: snapRes.snapshot?.rules.words.length ?? 0,
      excludedWordCount: snapRes.settings.roomTextExcludedKeywords.length,
      canEdit: true,
    });
  } finally {
    if (!ok) await bumpOp(c.env.DB, "room_text_rules", "settings", "error").catch(() => undefined);
  }
});

roomModerationRoutes.get("/v1/moderation/room-alerts", async (c) => {
  const s = await staff(c);
  humanOnly(s.agent);
  const [thresholds, state, canEdit] = await Promise.all([
    readRoomAlertThresholds(c.env.DB),
    readRoomAlertFiringState(c.env.DB),
    communityAdmin(c),
  ]);
  return c.json({
    thresholds,
    defaults: DEFAULT_ROOM_ALERT_THRESHOLDS,
    firing: state.firing,
    updatedAt: state.updatedAt,
    canEdit,
  });
});

roomModerationRoutes.put("/v1/moderation/room-alerts", async (c) => {
  let outcome: "success" | "denied" | "error" = "error";
  try {
    const s = await staff(c);
    humanOnly(s.agent);
    if (!(await communityAdmin(c))) throw new HttpError(403, "community_admin_required");
    const b = await jsonBody(c);
    const patch = b.thresholds;
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      throw new HttpError(400, "invalid_arguments");
    }
    const operationId = operationOf(b.operationId);
    const { after } = await conflictOnDuplicate(() =>
      writeRoomAlertThresholds(
        c.env.DB,
        patch as Record<string, unknown>,
        { memberId: s.member.id, kind: "human" },
        operationId,
        Date.now(),
      ),
    );
    const state = await readRoomAlertFiringState(c.env.DB);
    outcome = "success";
    return c.json({
      thresholds: after,
      defaults: DEFAULT_ROOM_ALERT_THRESHOLDS,
      firing: state.firing,
      updatedAt: state.updatedAt,
      canEdit: true,
    });
  } catch (err) {
    outcome = err instanceof HttpError && err.status < 500 ? "denied" : "error";
    throw err;
  } finally {
    if (outcome !== "success") await bumpOp(c.env.DB, "room_alerts", "settings", outcome).catch(() => undefined);
  }
});
