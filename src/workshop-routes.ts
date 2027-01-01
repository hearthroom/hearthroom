import { isRating } from "../shared/content-rating";
import { saveWorkshopPolicy } from './workshop-policy';
import { workshopOwnerAction } from './workshop-owner';
import { publishWorkshop,workshopCreatorAction } from "./workshop-publication";
import { Hono, type Context } from "hono";
import { countTop, listReplies, listTop, postComment, requireCommentViewer, sortOf } from "./comments";
import { queuePush } from "./community/push";
import { assertHostingServiceKey, libraryAllowsNsfw, memberNsfw, requireMember } from "./members";
import { HttpError, type Env } from "./types";
import {
  applyWorkshopEvents,
  batchGetWorkshops,
  commentWorkshopAt,
  drainProviderWorkshopOutbox,
  getWorkshopDetail,
  findMemberIdByExternal,
  listCardWorkshops,
  listMyWorkshopCards,
  listMyWorkshops,
  listWorkshopVersions,
  ownerOnlyWorkshopBaseStatus,
} from "./workshop";
import type { WorkshopOutboxEvent } from "./workshop-gateway";
import { getModerationWorkshopContent,revokeWorkshopByStaff } from "./workshop-staff";
import { DEFAULT_PROVIDER } from './providers';
import { claimedReview } from "./review-play-access";


const pageOf = (raw: string | undefined) => Math.min(500, Math.max(1, Math.floor(Number(raw)) || 1));

function langOf(c: Context<{ Bindings: Env }>): string {
  const q = c.req.query("lang");
  if (q) return q;
  const al = c.req.header("Accept-Language") ?? "";
  if (/zh-(?:cn|hans|sg)/i.test(al)) return "zh-Hans";
  if (/^ja\b/i.test(al)) return "ja";
  if (/^ko\b/i.test(al)) return "ko";
  if (/^en\b/i.test(al)) return "en";
  return "zh-Hant";
}

export const workshopRoutes = new Hono<{ Bindings: Env }>();

// Seek each role identifier independently. Starting from provider alone reads
// the whole Harbor catalog even when a single hosted role is requested.
const DEFAULT_ATTACH_CARD_ACCESS = `
  SELECT c.rating, c.status, c.public_blocked, c.author_num_id
  FROM (
    SELECT id FROM cards WHERE provider = '${DEFAULT_PROVIDER}' AND source_role_id = ?1
    UNION SELECT id FROM cards WHERE approved_hosted_role_id = ?1
  ) matches CROSS JOIN cards c ON c.id = matches.id
  WHERE c.provider = '${DEFAULT_PROVIDER}'
  LIMIT 2`;

// Ratings live here, not at the provider. It splits a model line's refusal rate by
// this answer and keeps it for a day, so it learns one yes or no about a listed card.
// A card listed before the questionnaire has no rating but is known not to be adult.
workshopRoutes.get("/internal/cards/restricted", async (c) => {
  c.header("Cache-Control", "private, no-store");
  assertHostingServiceKey(c);
  const roleId = c.req.query("roleId");
  if (!roleId) throw new HttpError(404, "not_found");
  const { results: [card, ...others] } = await c.env.DB.prepare(DEFAULT_ATTACH_CARD_ACCESS).bind(roleId)
    .all<{ rating: string | null; status: string }>();
  if (others.length || card?.status !== "approved") throw new HttpError(404, "not_found");
  return c.json({ roleId, restricted: card.rating === "R" });
});

// The viewer's own confirmation and region, never implied by being allowed to review.
async function defaultAttachAdultGate(db: D1Database, member: string | null) {
  const access = member ? await memberNsfw(db, member) : null;
  return !access || !access.countryRegion || access.countryRegion === "CN" ? "unavailable"
    : libraryAllowsNsfw(access) ? "confirmed" : "confirmation_required";
}

workshopRoutes.get("/internal/workshop/default-attach-access", async (c) => {
  c.header("Cache-Control", "private, no-store");
  assertHostingServiceKey(c);
  const roleId = c.req.query("roleId") ?? "";
  const rawAccount = c.req.query("accountNumId") ?? "";
  const accountNumId = Number(rawAccount);
  if (!roleId || !/^[1-9]\d*$/.test(rawAccount) || !Number.isSafeInteger(accountNumId)) {
    throw new HttpError(404, "not_found");
  }
  // In a review trial roleId is the submitted version. It may not be listed, or may
  // be an update rated differently from the listed one, so only the review answers.
  const reviewId = c.req.query("reviewId");
  if (reviewId !== undefined) {
    const review = await claimedReview(c.env.DB, reviewId, rawAccount, roleId);
    if (!review || !isRating(review.rating)) throw new HttpError(404, "not_found");
    return c.json({ roleId, accountNumId, rating: review.rating, adultGate: await defaultAttachAdultGate(c.env.DB, review.member_id) });
  }
  const [cards, member] = await Promise.all([
    c.env.DB.prepare(DEFAULT_ATTACH_CARD_ACCESS).bind(roleId)
      .all<{ rating: string; status: string; public_blocked: number; author_num_id: number }>(),
    findMemberIdByExternal(c.env.DB, DEFAULT_PROVIDER, accountNumId),
  ]);
  const [card] = cards.results;
  const listed = card?.status === "approved" && isRating(card.rating);
  // Provider sets this marker after resolving the source role's author in its own DB.
  const ownerPreview = c.req.query("ownerPreview") === "1" && (!card ||
    (card.author_num_id === accountNumId && ownerOnlyWorkshopBaseStatus(card.status)));
  if (cards.results.length > 1 || card?.public_blocked || (!listed && !ownerPreview)) {
    throw new HttpError(404, "not_found");
  }
  return c.json({ roleId, accountNumId, rating: card && isRating(card.rating) ? card.rating : "G", adultGate: await defaultAttachAdultGate(c.env.DB, member) });
});

workshopRoutes.post('/v1/workshops/:id/owner-action', async c => {
  c.header('Cache-Control','private, no-store');
  return c.json(await workshopOwnerAction(c, c.req.param('id'), await c.req.json().catch(()=>null)));
});

workshopRoutes.get("/v1/cards/:cardId/workshop", async (c) => {
  const res = await listCardWorkshops(c, c.req.param("cardId"), {
    sort: c.req.query("sort"),
    page: pageOf(c.req.query("page")),
    lang: langOf(c),
  });
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});



workshopRoutes.get("/v1/workshops", async (c) => {
  const raw = c.req.query("ids") ?? "";
  const ids = raw.split(",");
  const res = await batchGetWorkshops(c, ids);
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/workshops/:id", async (c) => {
  const res = await getWorkshopDetail(c, c.req.param("id"), langOf(c));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/workshops/:id/versions", async (c) => {
  const res = await listWorkshopVersions(c, c.req.param("id"), pageOf(c.req.query("page")));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/workshops/:id/comments", async (c) => {
  const { workshop, creatorMemberId } = await commentWorkshopAt(c, c.req.param("id"));
  c.header('Cache-Control', 'private, no-store');
  const res = await listTop(
    c.env.DB,
    { kind: "workshop", workshop: { id: workshop.id, creatorMemberId } },
    await requireCommentViewer(c),
    pageOf(c.req.query("page")),
    sortOf(c.req.query("sort")),
  );
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/workshops/:id/comments/count", async (c) => {
  const { workshop, creatorMemberId } = await commentWorkshopAt(c, c.req.param("id"));
  const count = await countTop(c.env.DB, { kind: "workshop", workshop: { id: workshop.id, creatorMemberId } });
  return c.json({ count }, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/workshops/:id/comments/:rootId/replies", async (c) => {
  const { workshop, creatorMemberId } = await commentWorkshopAt(c, c.req.param("id"));
  c.header('Cache-Control', 'private, no-store');
  const res = await listReplies(
    c.env.DB,
    { kind: "workshop", workshop: { id: workshop.id, creatorMemberId } },
    c.req.param("rootId"),
    await requireCommentViewer(c),
    pageOf(c.req.query("page")),
  );
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.post("/v1/workshops/:id/comments", async (c) => {
  const member = await requireMember(c);
  const { workshop, creatorMemberId } = await commentWorkshopAt(c, c.req.param("id"));
  const body = (await c.req.json().catch(() => ({}))) as { content?: unknown; parentId?: unknown; rootId?: unknown };
  const created = await postComment(c.env.DB, {
    target: { kind: "workshop", workshop: { id: workshop.id, creatorMemberId } },
    memberId: member.id,
    content: body.content,
    parentId: body.parentId,
    rootId: body.rootId,
    now: Date.now(),
  });
  queuePush(c);
  return c.json({ commentId: created.commentId, status: created.status }, 201, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/me/workshops", async (c) => {
  const res = await listMyWorkshops(c, langOf(c));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.post("/v1/me/workshops/:id/publish",async(c)=>{
 const body=await c.req.json().catch(()=>null);
 const result=await publishWorkshop(c,c.req.param("id"),body);
 return c.json(result,200,{"Cache-Control":"private, no-store"});
});



workshopRoutes.get("/v1/me/workshop-cards", async (c) => {
  const res = await listMyWorkshopCards(c, c.req.query("q") ?? "", langOf(c));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});



workshopRoutes.post("/v1/moderation/workshops/:id/revoke", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown; operationId?: unknown };
  const res = await revokeWorkshopByStaff(c, c.req.param("id"), body);
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

workshopRoutes.get("/v1/moderation/workshops/:id/content", async (c) => {
  const res = await getModerationWorkshopContent(c, c.req.param("id"), langOf(c));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

async function handleInternalWorkshopEvents(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "private, no-store");
  assertHostingServiceKey(c);
  const body = (await c.req.json().catch(() => ({}))) as { events?: unknown } & Record<string, unknown>;
  const events: WorkshopOutboxEvent[] = Array.isArray(body.events)
    ? (body.events as WorkshopOutboxEvent[])
    : typeof body.kind === "string"
      ? [body as unknown as WorkshopOutboxEvent]
      : [];
  const res = await applyWorkshopEvents(c.env, events);
  if (res.applied > 0) queuePush(c);
  return c.json({ ok: true, ...res }, 200);
}

async function handleInternalWorkshopSync(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "private, no-store");
  assertHostingServiceKey(c);
  const body = (await c.req.json().catch(() => ({}))) as { events?: unknown } & Record<string, unknown>;
  const pushed: WorkshopOutboxEvent[] = Array.isArray(body.events)
    ? (body.events as WorkshopOutboxEvent[])
    : typeof body.kind === "string"
      ? [body as unknown as WorkshopOutboxEvent]
      : [];
  let applied = 0;
  if (pushed.length > 0) {
    applied += (await applyWorkshopEvents(c.env, pushed)).applied;
  }
  const pulled = await drainProviderWorkshopOutbox(c.env);
  applied += pulled.applied;
  if (applied > 0) queuePush(c);
  return c.json({ ok: true, drained: pulled.drained, applied }, 200);
}

workshopRoutes.post("/internal/workshop/events", handleInternalWorkshopEvents);
workshopRoutes.post("/internal/workshop/sync", handleInternalWorkshopSync);

for(const action of ['unpublish','discard-changes'] as const){
 workshopRoutes.post(`/v1/me/workshops/:id/${action}`,async c=>c.json(await workshopCreatorAction(c,c.req.param('id'),await c.req.json().catch(()=>null),action),200,{'Cache-Control':'private, no-store'}));
}

workshopRoutes.post('/v1/cards/:cardId/workshop/policy',async c=>c.json(await saveWorkshopPolicy(c,c.req.param('cardId'),await c.req.json().catch(()=>null)),200,{'Cache-Control':'private, no-store'}));
