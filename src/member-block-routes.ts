import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireMember } from "./members";
import { bumpOp } from "./ops-metrics";
import {
  blockMemberByHandle,
  blockRoomMember,
  listBlocks,
  normalizeRoomCode,
  unblockMemberByHandle,
  unblockMemberById,
  type RoomBlockSyncBridge,
} from "./member-blocks";
import { HttpError, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;

/**
 * Player block-list API (`/v1/me/blocks`).
 * Always private & uncached; never exposes internal `members.id` or notifies the blocked user.
 */
export function createMemberBlockRoutes(getRoomBridge?: (env: Env) => RoomBlockSyncBridge | null) {
  const routes = new Hono<{ Bindings: Env }>();

  routes.use("/v1/me/blocks", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  routes.use("/v1/me/blocks/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  routes.use("/v1/me/blocks", bodyLimit({
    maxSize: 4096,
    onError: (c) => c.json({ error: "payload_too_large" }, 413),
  }));

  const bridgeOf = (c: Ctx): RoomBlockSyncBridge | null => {
    const injected = (c.env as Env & { roomBlockSyncBridge?: RoomBlockSyncBridge }).roomBlockSyncBridge;
    if (injected) return injected;
    return getRoomBridge ? getRoomBridge(c.env) : null;
  };

  routes.get("/v1/me/blocks", async (c) => {
    let outcome: "success" | "denied" | "error" = "error";
    try {
      const member = await requireMember(c);
      const offsetRaw = Number(c.req.query("offset") ?? 0);
      const limitRaw = c.req.query("limit") !== undefined ? Number(c.req.query("limit")) : undefined;
      if (!Number.isSafeInteger(offsetRaw) || offsetRaw < 0 || offsetRaw > 1000) {
        throw new HttpError(400, "invalid_arguments");
      }
      if (limitRaw !== undefined && (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 100)) {
        throw new HttpError(400, "invalid_arguments");
      }
      const data = await listBlocks(c.env.DB, member.id, { offset: offsetRaw, limit: limitRaw });
      outcome = "success";
      return c.json(data);
    } catch (err) {
      outcome = err instanceof HttpError && err.status < 500 ? "denied" : "error";
      throw err;
    } finally {
      await bumpOp(c.env.DB, "member_blocks", "list", outcome).catch(() => undefined);
    }
  });

  routes.post("/v1/me/blocks", async (c) => {
    let outcome: "success" | "denied" | "limit_reached" | "error" = "error";
    try {
      const member = await requireMember(c);
      const body: unknown = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new HttpError(400, "invalid_arguments");
      }
      const b = body as Record<string, unknown>;
      const roomCode = normalizeRoomCode(b.roomCode);
      const bridge = bridgeOf(c);
      const now = Date.now();

      const hasTargetMember = b.targetMemberId !== undefined;
      const hasHandle = b.handle !== undefined;
      if (hasTargetMember === hasHandle) {
        throw new HttpError(400, "invalid_arguments");
      }

      let result;
      if (hasTargetMember) {
        if (!roomCode) throw new HttpError(400, "invalid_arguments");
        result = await blockRoomMember(c.env.DB, {
          blockerMemberId: member.id,
          roomCode,
          targetMemberId: b.targetMemberId,
          nickname: b.nickname,
          avatar: b.avatar,
          cardName: b.cardName,
          now,
          roomBridge: bridge,
        });
      } else {
        result = await blockMemberByHandle(c.env.DB, {
          blockerMemberId: member.id,
          handle: b.handle,
          now,
          roomCode,
          roomBridge: bridge,
        });
      }
      outcome = "success";
      return c.json(result, result.alreadyBlocked ? 200 : 201);
    } catch (err) {
      if (err instanceof HttpError && err.message === "block_limit_reached") {
        outcome = "limit_reached";
      } else if (err instanceof HttpError && err.status < 500) {
        outcome = "denied";
      } else {
        outcome = "error";
      }
      throw err;
    } finally {
      await bumpOp(c.env.DB, "member_blocks", "block", outcome).catch(() => undefined);
    }
  });

  routes.delete("/v1/me/blocks/id/:blockId", async (c) => {
    let outcome: "success" | "denied" | "error" = "error";
    try {
      const member = await requireMember(c);
      const roomCode = normalizeRoomCode(c.req.query("roomCode"));
      const result = await unblockMemberById(c.env.DB, {
        blockerMemberId: member.id,
        blockId: c.req.param("blockId"),
        roomCode,
        roomBridge: bridgeOf(c),
      });
      outcome = "success";
      return c.json(result);
    } catch (err) {
      outcome = err instanceof HttpError && err.status < 500 ? "denied" : "error";
      throw err;
    } finally {
      await bumpOp(c.env.DB, "member_blocks", "unblock", outcome).catch(() => undefined);
    }
  });

  routes.delete("/v1/me/blocks/:handle", async (c) => {
    let outcome: "success" | "denied" | "error" = "error";
    try {
      const member = await requireMember(c);
      const roomCode = normalizeRoomCode(c.req.query("roomCode"));
      const result = await unblockMemberByHandle(c.env.DB, {
        blockerMemberId: member.id,
        handle: c.req.param("handle"),
        roomCode,
        roomBridge: bridgeOf(c),
      });
      outcome = "success";
      return c.json(result);
    } catch (err) {
      outcome = err instanceof HttpError && err.status < 500 ? "denied" : "error";
      throw err;
    } finally {
      await bumpOp(c.env.DB, "member_blocks", "unblock", outcome).catch(() => undefined);
    }
  });

  return routes;
}

export const memberBlockRoutes = createMemberBlockRoutes();
