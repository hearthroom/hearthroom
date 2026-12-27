import { note, type Pending } from "./analytics";
import { hashDeviceToken } from "./reward-device";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { EVENT_PAGE_SIZE } from "../shared/card-events";
import { eventCards, eventSummaries, type EventSort } from "./card-event-list";
import { assignGroups, enterEvent, eventEntries, getEvent, listEvents, myEntries, manageEntry, removeEntry, saveEvent, setEventState, withdrawEntry, type CardEvent, type EventInput } from "./card-events";
import { memberNsfw, requireMember } from "./members";
import { operationOf } from "./moderation";
import { awardListView, cancelMark, confirmMark, markAppeal, proposeMark, recalculateAwards, releaseAwards, retryPayout, reviewAwards, setExpectedDate, type AwardAct, type AwardViewer } from "./event-awards";
import { queuePush } from "./community/push";
import { DEFAULT_PROVIDER } from "./providers";
import { pickCandidates } from "./xmas-pick";
import { communityAdmin, humanOnly, requireCommunityAdmin, staff } from "./staff";
import { HttpError, type Env } from "./types";

/**
 * 卡片賽事的路由。
 * 公開（/v1/card-events）：賽事列表與名單。
 * 後台（/v1/review/card-events）：審核人可讀，寫入要真人且是本站應用管理員。
 * 作者（/v1/me/card-events）：看自己報的卡、報名或換卡、退出；只收預設供應商的卡。
 * 非 events 成員的 404 由 index.ts 的閘門統一處理；規則與驗證在 card-events.ts。
 */
type Ctx = Context<{ Bindings: Env }>;

/**
 * 報名被拒的原因寫進這次請求的統計（detail），看得出一鍵改為僅自己之後 card_shared 有沒有變少。
 * 只收固定的幾種，其他一律 other；不帶卡號、帳號。
 */
const ENTRY_REFUSALS = new Set(["event_signup_not_open", "event_signup_closed", "event_entry_removed", "event_card_public", "event_card_shared", "event_replace_invalid", "event_card_taken", "event_entry_limit", "visibility_sync_pending"]);
export const entryRefusal = (e: unknown): string =>
  e instanceof HttpError && ENTRY_REFUSALS.has(e.message) ? e.message.replace(/^(event|visibility)_/, "") : "other";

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

/** 發獎名單：真人審核員可讀、可核對與提案；要管理員的動作另外過 editor。 */
async function awardViewer(c: Ctx, admin?: true): Promise<AwardViewer> {
  const s = await staff(c);
  humanOnly(s.agent);
  if (admin) await requireCommunityAdmin(c);
  const [manages, access] = await Promise.all([admin ?? communityAdmin(c), memberNsfw(c.env.DB, s.member.id)]);
  return { memberId: s.member.id, admin: manages, adultAllowed: access.ageVerifiedAt !== null, lang: c.req.query("lang") ?? "zh" };
}
async function awardAct(c: Ctx, admin?: true): Promise<{ a: AwardAct; body: Record<string, unknown> }> {
  const viewer = await awardViewer(c, admin), body = await bodyOf(c);
  return { a: { event: c.req.param("id")!, viewer, operationId: operationOf(body.operationId), now: Date.now() }, body };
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

/** 公開名單要的讀者資訊：榜單可見度版本與成人開關，跟公開榜用同一套讀法（index.ts 傳入）。 */
export interface CardEventDeps { revision: (c: Ctx) => Promise<number>; allowNsfw: (c: Ctx) => Promise<boolean> }

const SORTS = ["heat", "favorites", "talks", "rank"];
const digits = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n)) throw new HttpError(400, "event_query_invalid");
  return n;
};

export function cardEventRoutes(deps: CardEventDeps): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("/v1/card-events", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
  app.use("/v1/card-events/*", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });

  // 公開讀取：含成人開關的個人化結果，不進共用快取。草稿跟不存在一樣 404。
  app.get("/v1/card-events", async (c) => {
    const [revision, allowNsfw] = await Promise.all([deps.revision(c), deps.allowNsfw(c)]);
    return c.json(await eventSummaries(c.env, revision, c.req.query("lang") ?? "", allowNsfw, Date.now(), c.executionCtx));
  });

  app.get("/v1/card-events/:id/cards", async (c) => {
    const sort = c.req.query("sort");
    if (sort !== undefined && !SORTS.includes(sort)) throw new HttpError(400, "event_query_invalid");
    const offset = digits(c.req.query("offset")) ?? 0, group = digits(c.req.query("group"));
    // 屆次 ID 只含小寫英數與連字號，逗號表示合併查詢。一次讀取避免按輸入長度逐一查庫。
    const ids = new Set(c.req.param("id").split(","));
    const events = ids.size === 1
      ? [await getEvent(c.env.DB, c.req.param("id"))].filter((e): e is CardEvent => !!e)
      : (await listEvents(c.env.DB)).filter(e => ids.has(e.id));
    if (events.length !== ids.size || events.some(e => e.state === "draft")) throw new HttpError(404, "not_found");
    const [revision, allowNsfw] = await Promise.all([deps.revision(c), deps.allowNsfw(c)]);
    return c.json(await eventCards(c.env, events, { sort: sort as EventSort | undefined, group, tag: c.req.query("tag") || undefined, offset, limit: EVENT_PAGE_SIZE },
      { revision, lang: c.req.query("lang") ?? "", allowNsfw }, c.executionCtx));
  });

  app.use("/v1/review/card-events", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
  app.use("/v1/review/card-events/*", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });

  app.get("/v1/review/card-events", async (c) => {
    const s = await staff(c);
    return c.json({ canEdit: !s.agent && (await communityAdmin(c)), items: await listEvents(c.env.DB) });
  });

  app.get("/v1/review/card-events/:id", async (c) => {
    const s = await staff(c), db = c.env.DB;
    const event = await getEvent(db, c.req.param("id"));
    if (!event) throw new HttpError(404, "not_found");
    const [admin, access] = await Promise.all([communityAdmin(c), memberNsfw(db, s.member.id)]);
    return c.json({ canEdit: !s.agent && admin, event, entries: await eventEntries(db, event.id, c.req.query("lang") ?? "zh", access.ageVerifiedAt !== null) });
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
    return c.json(await setEventState(c.env.DB, c.req.param("id"), b.state, actor, operationOf(b.operationId), Date.now(), b.expectedRevision));
  });

  app.put("/v1/review/card-events/:id/groups", limit, async (c) => {
    const actor = await editor(c);
    const b = await bodyOf(c);
    return c.json(await assignGroups(c.env.DB, c.req.param("id"), b.items as never, actor, operationOf(b.operationId), Date.now(), b.expectedRevision));
  });

  app.post("/v1/review/card-events/:id/entries/:roleId/state", limit, async (c) => {
    const actor = await editor(c);
    const b = await bodyOf(c), roleId = c.req.param("roleId");
    const eventId = c.req.param("id"), operationId = operationOf(b.operationId);
    if (b.state === "unban_entry" || b.state === "grant_update" || b.state === "revoke_update") {
      const updateCredits = await manageEntry(c.env.DB, { eventId, roleId, action: b.state, actor, operationId, now: Date.now() });
      return c.json({ roleId, updateCredits });
    }
    if (b.state !== "removed" || (b.ban !== undefined && typeof b.ban !== "boolean")) throw new HttpError(400, "event_invalid", undefined, { field: "state" });
    await removeEntry(c.env, { eventId, provider: DEFAULT_PROVIDER, roleId, reason: b.reason, ban: b.ban === true, actor, operationId, now: Date.now() });
    return c.json({ roleId, state: b.ban ? "removed" : "withdrawn" });
  });

  // ---- 發獎名單（規則在 event-awards.ts）----
  app.get("/v1/review/card-events/:id/awards", async (c) => c.json(await awardListView(c.env.DB, c.req.param("id"), await awardViewer(c), Date.now())));

  app.post("/v1/review/card-events/:id/awards/review", limit, async (c) => {
    const { a, body } = await awardAct(c);
    return c.json(await reviewAwards(c.env, a, body.digest));
  });

  app.post("/v1/review/card-events/:id/awards/marks", limit, async (c) => {
    const { a, body } = await awardAct(c);
    return c.json(await proposeMark(c.env, a, { cardId: body.cardId, action: body.action, reason: body.reason }));
  });

  app.post("/v1/review/card-events/:id/awards/marks/:markId/:step", limit, async (c) => {
    const step = c.req.param("step"), id = digits(c.req.param("markId"))!;
    if (!["confirm", "cancel", "appeal", "resolve"].includes(step)) throw new HttpError(404, "not_found");
    const { a } = await awardAct(c, step === "cancel" ? undefined : true);
    if (step === "cancel") return c.json(await cancelMark(c.env, a, id));
    if (step !== "confirm") return c.json(await markAppeal(c.env, a, id, step === "resolve"));
    const view = await confirmMark(c.env, a, id);
    queuePush(c);
    return c.json(view);
  });

  app.post("/v1/review/card-events/:id/awards/recalculate", limit, async (c) => {
    const { a, body } = await awardAct(c, true);
    return c.json(await recalculateAwards(c.env, a, { reason: body.reason }, () => pickCandidates(c.env, a.now, true)));
  });

  app.post("/v1/review/card-events/:id/awards/expected-date", limit, async (c) => {
    const { a, body } = await awardAct(c, true);
    return c.json(await setExpectedDate(c.env, a, { expectedAt: body.expectedAt, reason: body.reason }));
  });

  app.post("/v1/review/card-events/:id/awards/release", limit, async (c) => {
    const { a, body } = await awardAct(c, true);
    return c.json(await releaseAwards(c.env, a, body.digest));
  });

  app.post("/v1/review/card-events/:id/awards/payouts/:key/retry", limit, async (c) => {
    const { a } = await awardAct(c, true);
    return c.json(await retryPayout(c.env, a, c.req.param("key")));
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
    try {
      await enterEvent(c.env, { event, memberId, provider: DEFAULT_PROVIDER, roleId, token, deviceHash: await hashDeviceToken(c.env, c.req.header("X-Device-Token")), replaceRoleId, now: Date.now() });
    } catch (e) {
      note(c as unknown as { get(key: "ev"): Pending | undefined }, { detail: entryRefusal(e) });
      throw e;
    }
    return mine(c, event, memberId);
  });

  app.delete("/v1/me/card-events/:id/entry/:roleId", async (c) => {
    const { event, memberId } = await authorEvent(c);
    await withdrawEntry(c.env, { event, memberId, provider: DEFAULT_PROVIDER, roleId: c.req.param("roleId"), now: Date.now() });
    return mine(c, event, memberId);
  });

  return app;
}
