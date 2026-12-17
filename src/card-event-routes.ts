import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { assignGroups, listEvents, saveEvent, setEventState, type EventInput } from "./card-events";
import { operationOf } from "./moderation";
import { communityAdmin, humanOnly, requireCommunityAdmin, staff } from "./staff";
import { HttpError, type Env } from "./types";

/**
 * 卡片賽事的後台路由（審核路徑 /v1/review/card-events）：審核人可讀，寫入要真人且是本站應用管理員。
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
    await assignGroups(c.env.DB, c.req.param("id"), b.items as never, actor, operationOf(b.operationId), Date.now());
    return c.json({ ok: true });
  });

  return app;
}
