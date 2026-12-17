import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { assignGroups, enterEvent, getEvent, listEvents, myEntries, removeEntry, saveEvent, setEventState, withdrawEntry, type CardEvent, type EventInput } from "./card-events";
import { requireMember } from "./members";
import { operationOf } from "./moderation";
import { DEFAULT_PROVIDER } from "./providers";
import { communityAdmin, humanOnly, requireCommunityAdmin, staff } from "./staff";
import { HttpError, type Env } from "./types";

/**
 * 卡片賽事的路由。
 * 後台（/v1/review/card-events）：審核人可讀，寫入要真人且是本站應用管理員。
 * 作者（/v1/me/card-events）：看自己報的卡、報名或換卡、退出；只收預設供應商的卡。
 * 非 events 成員的 404 由 index.ts 的閘門統一處理；規則與驗證在 card-events.ts。
 */
type Ctx = Context<{ Bindings: Env }>;

const limit = bodyLimit({ maxSize: 128 * 1024, onError: (c) => c.json({ error: "event_invalid", field: "body" }, 400) });
const bodyOf = async (c: Ctx) => {
  const b = await c.req.json().catch(() => null);
  return (b && typeof b === "object" && !Array.isArray(b) ? b : {}) as Record<string, unknown>;
};

/** 寫入閘門：審核人、不是 AI 帳號、Provider 說是本站應用管理員。 */
async function editor(c: Ctx): Promise<string> {
  const s = await staff(c);
  humanOnly(s.agent);
  await requireCommunityAdmin(c);
  return s.member.id;
}

/** 作者端共用：認人、找屆次（草稿跟不存在一樣）。 */
async function authorEvent(c: Ctx): Promise<{ memberId: string; event: CardEvent }> {
  const member = await requireMember(c);
  if (member.provider !== DEFAULT_PROVIDER) throw new HttpError(404, "card_not_found");
  const event = await getEvent(c.env.DB, c.req.param("id")!);
  if (!event || event.state === "draft") throw new HttpError(404, "not_found");
  return { memberId: member.id, event };
}
const mine = async (c: Ctx, event: CardEvent, memberId: string) =>
  c.json({ entries: await myEntries(c.env.DB, event.id, memberId, c.req.query("lang")), limit: event.perAuthor });

export function cardEventRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("/v1/review/card-events", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
  app.use("/v1/review/card-events/*", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });

  app.get("/v1/review/card-events", async (c) => {
    const s = await staff(c);
    return c.json({ canEdit: !s.agent && (await communityAdmin(c)), items: await listEvents(c.env.DB) });
  });

  app.post("/v1/review/card-events", limit, async (c) => {
    const actor = await editor(c);
    const { operationId, ...input } = await bodyOf(c);
    return c.json(await saveEvent(c.env.DB, input as unknown as EventInput, actor, operationOf(operationId), Date.now()));
  });

  app.post("/v1/review/card-events/:id/state", limit, async (c) => {
    const actor = await editor(c);
    const b = await bodyOf(c);
    if (b.state !== "open" && b.state !== "cancelled") throw new HttpError(400, "event_invalid", undefined, { field: "state" });
    return c.json(await setEventState(c.env.DB, c.req.param("id"), b.state, actor, operationOf(b.operationId), Date.now()));
  });

  app.put("/v1/review/card-events/:id/groups", limit, async (c) => {
    const actor = await editor(c);
    const b = await bodyOf(c);
    return c.json(await assignGroups(c.env.DB, c.req.param("id"), b.items as never, actor, operationOf(b.operationId), Date.now()));
  });

  app.post("/v1/review/card-events/:id/entries/:roleId/state", limit, async (c) => {
    const actor = await editor(c);
    const b = await bodyOf(c), roleId = c.req.param("roleId");
    if (b.state !== "removed") throw new HttpError(400, "event_invalid", undefined, { field: "state" });
    await removeEntry(c.env, { eventId: c.req.param("id"), provider: DEFAULT_PROVIDER, roleId, reason: b.reason, actor, operationId: operationOf(b.operationId), now: Date.now() });
    return c.json({ roleId, state: "removed" });
  });

  app.use("/v1/me/card-events/*", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });

  app.get("/v1/me/card-events/:id", async (c) => {
    const { event, memberId } = await authorEvent(c);
    return mine(c, event, memberId);
  });

  app.put("/v1/me/card-events/:id/entry", limit, async (c) => {
    const { event, memberId } = await authorEvent(c);
    const { roleId, replaceRoleId } = await bodyOf(c);
    if (typeof roleId !== "string" || !roleId) throw new HttpError(400, "event_invalid", undefined, { field: "roleId" });
    if (replaceRoleId !== undefined && typeof replaceRoleId !== "string") throw new HttpError(400, "event_invalid", undefined, { field: "replaceRoleId" });
    const token = c.req.header("Authorization")!.replace(/^Bearer\s+/i, "");
    await enterEvent(c.env, { event, memberId, provider: DEFAULT_PROVIDER, roleId, token, replaceRoleId, now: Date.now() });
    return mine(c, event, memberId);
  });

  app.delete("/v1/me/card-events/:id/entry/:roleId", async (c) => {
    const { event, memberId } = await authorEvent(c);
    await withdrawEntry(c.env, { event, memberId, provider: DEFAULT_PROVIDER, roleId: c.req.param("roleId"), now: Date.now() });
    return mine(c, event, memberId);
  });

  return app;
}
