import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { featureOn } from "./feature-gates";
import { requireMember } from "./members";
import { deliverNewRoomReportAlerts } from "./room-report-alerts";
import {
  listRecentReportableRooms,
  myRoomReports,
  submitRoomReport,
  type RoomReportBridge,
} from "./room-reports";
import { HttpError, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;

/**
 * Player room-report & off-room recent-rooms routes (Phase 2, D-20261225-17).
 * - `POST /v1/rooms/:code/reports`: submit or append/replace evidence (live or post-end within retention).
 * - `GET /v1/me/room-reports`: reporter's own receipts (never exposes evidence text).
 * - `GET /v1/me/recent-rooms`: off-room entry for left/removed/post-end players within retention window.
 */
export function createRoomReportRoutes(getRoomBridge?: (env: Env) => RoomReportBridge | null) {
  const routes = new Hono<{ Bindings: Env }>();

  for (const path of ["/v1/rooms/:code/reports", "/v1/me/room-reports", "/v1/me/recent-rooms"]) {
    routes.use(path, async (c, next) => {
      c.header("Cache-Control", "private, no-store");
      await next();
    });
  }
  routes.use("/v1/rooms/:code/reports", bodyLimit({
    maxSize: 8192,
    onError: (c) => c.json({ error: "payload_too_large" }, 413),
  }));

  const bridgeOf = (c: Ctx): RoomReportBridge | null => {
    const injected = (c.env as Env & { roomReportBridge?: RoomReportBridge }).roomReportBridge;
    if (injected) return injected;
    return getRoomBridge ? getRoomBridge(c.env) : null;
  };

  routes.post("/v1/rooms/:code/reports", async (c) => {
    const member = await requireMember(c);
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "invalid_arguments");
    }
    const b = body as Record<string, unknown>;
    try {
      const result = await submitRoomReport(c.env.DB, {
        roomCode: c.req.param("code"),
        reporterId: member.id,
        targetMemberId: b.targetMemberId,
        reportTarget: b.reportTarget,
        anchorSeq: b.anchorSeq,
        reason: b.reason,
        note: b.note,
        operationId: b.operationId,
        replaceReportId: b.replaceReportId,
        roomBridge: bridgeOf(c),
        now: Date.now(),
      });
      const { groupCreated, ...publicResult } = result;
      if (groupCreated && c.env.CARD_REPORT_DISCORD_WEBHOOK) {
        const injectedSend = (c.env as Env & { roomReportAlertSend?: unknown }).roomReportAlertSend;
        const send = typeof injectedSend === "function"
          ? (injectedSend as (url: string, init: RequestInit) => Promise<Response>)
          : fetch;
        const notify = deliverNewRoomReportAlerts(
          c.env.DB,
          c.env.CARD_REPORT_DISCORD_WEBHOOK,
          Date.now(),
          send,
          c.env.COMMUNITY_SITE_URL,
        ).catch(() => console.warn("New room report alert delivery unavailable"));
        try { c.executionCtx.waitUntil(notify); } catch { void notify; }
      }
      return c.json(publicResult, publicResult.replay || publicResult.deduplicated ? 200 : 201);
    } catch (err) {
      if (err instanceof HttpError && err.message === "room_report_snippet_limit") {
        const extra = (err.extra ?? {}) as { oldest?: { id: string; reason: string; createdAt: number } };
        return c.json({
          error: "room_report_snippet_limit",
          maxSnippets: 3,
          canReplace: true,
          ...(extra.oldest ? { oldest: extra.oldest } : {}),
        }, 409);
      }
      throw err;
    }
  });

  routes.get("/v1/me/room-reports", async (c) => {
    const member = await requireMember(c);
    const offsetRaw = Number(c.req.query("offset") ?? 0);
    const limitRaw = c.req.query("limit") !== undefined ? Number(c.req.query("limit")) : undefined;
    if (!Number.isSafeInteger(offsetRaw) || offsetRaw < 0 || offsetRaw > 30_000) {
      throw new HttpError(400, "invalid_arguments");
    }
    if (limitRaw !== undefined && (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 50)) {
      throw new HttpError(400, "invalid_arguments");
    }
    return c.json(await myRoomReports(c.env.DB, member.id, {
      offset: offsetRaw,
      limit: limitRaw,
      locale: c.req.header("Accept-Language") ?? "zh-Hant",
    }));
  });

  routes.get("/v1/me/recent-rooms", async (c) => {
    const member = await requireMember(c);
    const limitRaw = c.req.query("limit") !== undefined ? Number(c.req.query("limit")) : 20;
    if (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 50) {
      throw new HttpError(400, "invalid_arguments");
    }
    const roomsOpen = await featureOn(c, "rooms");
    return c.json({ items: await listRecentReportableRooms(c.env.DB, member.id, Date.now(), limitRaw, roomsOpen) });
  });

  return routes;
}
