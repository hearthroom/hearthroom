import { ALTERNATE_COVER_KEY, deleteAlternateCoverObjects } from "./alternate-cover";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CARD_NUMBER } from "./cards";
import { hostingKey } from "./hosting";
import { cardAuthorMemberSql, memberNsfw, requireReviewer } from "./members";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER, openApiBaseOf } from "./providers";
import { resetQueueCountsMemo, REVIEW_NOTE_MAX } from "./review";
import { HttpError, type Env } from "./types";

const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type State = "hiding" | "hidden" | "restoring" | "restored" | "purging" | "purged";
type Transition = "hiding" | "restoring" | "purging";
type Final = "hidden" | "restored" | "purged";
type Removal = {
  removal_id: string;
  card_id: number;
  provider: typeof DEFAULT_PROVIDER;
  source_role_id: string;
  reviewer_id: string;
  reason: string;
  state: State;
  hidden_at: number | null;
  expires_at: number | null;
  transition_id: string | null;
  restore_reviewer_id: string | null;
};
type Target = { id: number; requires_age: number | null; author_member_id: string };
type Receipt = { sourceRoleId: string; removalId: string; operationId: string; state: Final; hiddenAt: number; expiresAt: number };

const TRANSITIONS = {
  hiding: { action: "hide", final: "hidden", metric: "delete" },
  restoring: { action: "restore", final: "restored", metric: "restore" },
  purging: { action: "purge", final: "purged", metric: "purge" },
} as const;

const ACTIVE_HUMAN_REVIEWER = `EXISTS (
  SELECT 1 FROM reviewers r WHERE r.member_id=? AND r.revoked_at IS NULL AND NOT EXISTS(
    SELECT 1 FROM review_agents a WHERE a.member_id=r.member_id AND a.revoked_at IS NULL))`;

const REQUIRES_AGE = `(c.rating='R' OR EXISTS (
  SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending' AND s.rating='R'))`;
const TARGET_ADMISSION = `${cardAuthorMemberSql("c")}<>?
  AND (NOT COALESCE(${REQUIRES_AGE},0) OR EXISTS (
    SELECT 1 FROM members m WHERE m.id=? AND m.age_verified_at IS NOT NULL))
  AND ${ACTIVE_HUMAN_REVIEWER}`;

export const reviewerCardDeleteRoutes = new Hono<{ Bindings: Env }>();
reviewerCardDeleteRoutes.use("/v1/review/cards/*", bodyLimit({ maxSize: 4096 }));

function publicRemoval(row: Removal, operationId?: string) {
  return { cardNumber: row.card_id, state: row.state, reason: row.reason,
    hiddenAt: row.hidden_at, expiresAt: row.expires_at, ...(operationId ? { operationId } : {}) };
}

async function targetOf(db: D1Database, card: string, reviewer: string) {
  if (!CARD_NUMBER.test(card)) throw new HttpError(404, "card_not_found");
  const target = await db.prepare(`SELECT c.id,${REQUIRES_AGE} AS requires_age,
      ${cardAuthorMemberSql("c")} AS author_member_id
    FROM cards c WHERE c.id=? AND c.provider=? AND
      (c.status IN ('approved','unlisted') OR c.approved_version_id IS NOT NULL OR EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id))`)
    .bind(Number(card), DEFAULT_PROVIDER).first<Target>();
  if (!target) throw new HttpError(404, "card_not_found");
  if (target.author_member_id === reviewer) throw new HttpError(403, "moderation_self_review");
  if (target.requires_age && (await memberNsfw(db, reviewer)).ageVerifiedAt === null) {
    throw new HttpError(403, "age_verification_required");
  }
  return target;
}

async function activeRemoval(db: D1Database, card: number) {
  return db.prepare("SELECT * FROM reviewer_card_deletions WHERE card_id=? AND state<>'restored'").bind(card).first<Removal>();
}

async function providerTransition(env: Env, row: Removal, state: Transition, operationId: string): Promise<Receipt> {
  const key = hostingKey(env, row.provider);
  if (!key) throw new HttpError(503, "hosting_unavailable");
  const { action, final } = TRANSITIONS[state];
  const path = `/open/v1/hosting/work-access/${encodeURIComponent(row.source_role_id)}/reviewer-deletion`;
  const response = await fetch(openApiBaseOf(env, row.provider) + path, {
    method: "POST", headers: { "X-Hosting-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ action, removalId: row.removal_id, operationId }),
    redirect: "manual", signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new HttpError(503, "reviewer_card_deletion_pending"); });
  if (state === "restoring" && response.status === 410) throw new HttpError(410, "reviewer_card_deletion_expired");
  if (!response.ok) throw new HttpError(503, "reviewer_card_deletion_pending");
  const receipt = await response.json<Receipt>().catch(() => null);
  if (!receipt || receipt.sourceRoleId !== row.source_role_id || receipt.removalId !== row.removal_id ||
      receipt.operationId !== operationId || receipt.state !== final || !Number.isSafeInteger(receipt.hiddenAt) ||
      receipt.expiresAt !== receipt.hiddenAt + 30 * 24 * 60 * 60 * 1000) {
    throw new HttpError(503, "reviewer_card_deletion_invalid_receipt");
  }
  return receipt;
}

async function clearExpiredCardContent(env: Env, row: Removal) {
  // Capture object identities before scrubbing version and card-number refs.
  // Keep them on this purge for retry until the object store confirms removal.
  const cleared = await env.DB.prepare(`UPDATE reviewer_card_deletions
    SET content_cleared_at=?,cover_keys=(
      SELECT json_group_array(key) FROM (
        SELECT cover_alternate_key AS key FROM card_numbers WHERE num=reviewer_card_deletions.card_id
          AND provider=reviewer_card_deletions.provider AND source_role_id=reviewer_card_deletions.source_role_id
        UNION
        SELECT cover_alternate_key FROM hosting_versions WHERE card_id=reviewer_card_deletions.card_id
          OR submission_id IN(SELECT id FROM review_submissions WHERE card_id=reviewer_card_deletions.card_id)
      ) WHERE key IS NOT NULL)
    WHERE removal_id=? AND state='purging' AND transition_id=? AND content_cleared_at IS NULL
    RETURNING cover_keys`).bind(Date.now(), row.removal_id, row.transition_id).first<string>("cover_keys");
  const stored = cleared ?? await env.DB.prepare("SELECT cover_keys FROM reviewer_card_deletions WHERE removal_id=?")
    .bind(row.removal_id).first<string>("cover_keys");
  for (const key of JSON.parse(stored ?? "[]") as string[]) {
    if (!ALTERNATE_COVER_KEY.test(key) || !env.AVATARS) throw new HttpError(503, "reviewer_card_deletion_pending");
    const referenced = await env.DB.prepare(`SELECT (
      EXISTS(SELECT 1 FROM card_numbers WHERE cover_alternate_key=?1)
      OR EXISTS(SELECT 1 FROM hosting_versions WHERE cover_alternate_key=?1)) AS referenced`)
      .bind(key).first<number>("referenced");
    if (referenced === null) throw new HttpError(503, "reviewer_card_deletion_pending");
    if (referenced === 0) await deleteAlternateCoverObjects(env.AVATARS, 'alternate-covers/' + key);
  }
}

async function completeTransition(env: Env, row: Removal, state: Transition) {
  const operationId = state === "hiding" ? row.removal_id : row.transition_id;
  if (!operationId) throw new HttpError(503, "reviewer_card_deletion_pending");
  try {
    const receipt = await providerTransition(env, row, state, operationId);
    if (state === "purging") await clearExpiredCardContent(env, row);
    await env.DB.prepare(`UPDATE reviewer_card_deletions SET state=?,hidden_at=?,expires_at=?,updated_at=?,cover_keys='[]'
      WHERE removal_id=? AND state=? AND transition_id IS ?`)
      .bind(receipt.state, receipt.hiddenAt, receipt.expiresAt, Date.now(), row.removal_id, state, row.transition_id).run();
    resetQueueCountsMemo();
    return (await env.DB.prepare("SELECT * FROM reviewer_card_deletions WHERE removal_id=?").bind(row.removal_id).first<Removal>())!;
  } catch (error) {
    if (state === "restoring" && error instanceof HttpError && error.status === 410) {
      await env.DB.prepare(`UPDATE reviewer_card_deletions SET state='hidden',transition_id=NULL,restore_reviewer_id=NULL
        WHERE removal_id=? AND state='restoring' AND transition_id=?`).bind(row.removal_id, operationId).run();
    }
    await bumpOp(env.DB, "reviewer_card_deletion", TRANSITIONS[state].metric, "error");
    throw error;
  }
}

async function requestBody(req: { json(): Promise<unknown> }) {
  const body = await req.json().catch(() => null) as { operationId?: unknown; reason?: unknown } | null;
  if (typeof body?.operationId !== "string" || (!UUID.test(body.operationId) || body.operationId === NIL_UUID)) {
    throw new HttpError(400, "invalid_arguments", undefined, { field: "operationId" });
  }
  return { operationId: body.operationId.toLowerCase(), reason: typeof body.reason === "string" ? body.reason.trim() : "" };
}

reviewerCardDeleteRoutes.get("/v1/review/cards/deleted", async c => {
  const member = await requireReviewer(c);
  const after = c.req.query("after");
  if (after && !CARD_NUMBER.test(after)) throw new HttpError(400, "invalid_arguments", undefined, { field: "after" });
  const canReviewAdult = (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt !== null;
  const page = await c.env.DB.prepare(`SELECT d.* FROM reviewer_card_deletions d JOIN cards c ON c.id=d.card_id
    WHERE d.state IN ('hiding','hidden','restoring','purging') AND d.card_id>?
      AND (NOT COALESCE(${REQUIRES_AGE},0) OR ?) AND ${cardAuthorMemberSql("c")}<>?
    ORDER BY d.card_id LIMIT 51`).bind(Number(after ?? 0), Number(canReviewAdult), member.id).all<Removal>();
  const items = page.results.slice(0, 50);
  return c.json({ items: items.map(row => publicRemoval(row)),
    ...(page.results.length > items.length ? { nextAfter: items.at(-1)!.card_id } : {}) }, 200, { "Cache-Control": "private, no-store" });
});

reviewerCardDeleteRoutes.post("/v1/review/cards/:card/delete", async c => {
  const member = await requireReviewer(c);
  const db = c.env.DB;
  const target = await targetOf(db, c.req.param("card"), member.id);
  const { operationId, reason } = await requestBody(c.req);
  if (!reason || reason.length > REVIEW_NOTE_MAX) throw new HttpError(400, "invalid_arguments", undefined, { field: "reason" });
  const existing = await db.prepare("SELECT * FROM reviewer_card_deletions WHERE removal_id=?").bind(operationId).first<Removal>();
  if (existing && (existing.card_id !== target.id || existing.reviewer_id !== member.id || existing.reason !== reason)) {
    throw new HttpError(409, "reviewer_card_deletion_conflict");
  }
  if (!existing) {
    const added = await db.prepare(`INSERT OR IGNORE INTO reviewer_card_deletions
      (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
      SELECT ?,c.id,c.provider,c.source_role_id,?,?,c.public_blocked,'hiding',?
      FROM cards c WHERE c.id=? AND c.provider=? AND ${TARGET_ADMISSION}`)
      .bind(operationId, member.id, reason, Date.now(), target.id, DEFAULT_PROVIDER, member.id, member.id, member.id).run();
    if (added.meta.changes) resetQueueCountsMemo();
  }
  let row = existing ?? await activeRemoval(db, target.id);
  if (!row || row.removal_id !== operationId || row.reviewer_id !== member.id || row.reason !== reason) {
    throw new HttpError(409, "reviewer_card_deletion_conflict");
  }
  if (row.state === "hiding") row = await completeTransition(c.env, row, "hiding");
  return c.json(publicRemoval(row, operationId), 200, { "Cache-Control": "private, no-store" });
});

reviewerCardDeleteRoutes.post("/v1/review/cards/:card/restore", async c => {
  const member = await requireReviewer(c);
  const db = c.env.DB;
  const target = await targetOf(db, c.req.param("card"), member.id);
  const { operationId } = await requestBody(c.req);
  const replay = await db.prepare("SELECT * FROM reviewer_card_deletions WHERE transition_id=?").bind(operationId).first<Removal>();
  if (replay && (replay.card_id !== target.id || replay.restore_reviewer_id !== member.id)) {
    throw new HttpError(409, "reviewer_card_deletion_conflict");
  }
  if (replay?.state === "restored") return c.json(publicRemoval(replay, operationId), 200, { "Cache-Control": "private, no-store" });
  const current = replay ?? await activeRemoval(db, target.id);
  if (!current) throw new HttpError(409, "reviewer_card_deletion_conflict");
  if (current.state === "purging" || current.state === "purged") throw new HttpError(410, "reviewer_card_deletion_expired");
  if (current.state === "hidden" && current.expires_at !== null && current.expires_at <= Date.now()) {
    throw new HttpError(410, "reviewer_card_deletion_expired");
  }
  if (!replay && current.state === "hidden") {
    await db.prepare(`UPDATE OR IGNORE reviewer_card_deletions SET state='restoring',transition_id=?,restore_reviewer_id=?,updated_at=?
      WHERE removal_id=? AND state='hidden' AND expires_at>?
        AND EXISTS(SELECT 1 FROM cards c WHERE c.id=reviewer_card_deletions.card_id AND ${TARGET_ADMISSION})`)
      .bind(operationId, member.id, Date.now(), current.removal_id, Date.now(), member.id, member.id, member.id).run();
  }
  const row = replay ?? await activeRemoval(db, target.id);
  if (!row || row.state !== "restoring" || row.transition_id !== operationId || row.restore_reviewer_id !== member.id) {
    throw new HttpError(409, "reviewer_card_deletion_conflict");
  }
  return c.json(publicRemoval(await completeTransition(c.env, row, "restoring"), operationId), 200, { "Cache-Control": "private, no-store" });
});

export async function reconcileReviewerCardDeletions(env: Env, now: number): Promise<void> {
  const due = await env.DB.prepare(`SELECT * FROM reviewer_card_deletions WHERE state='hidden' AND expires_at<=?
    ORDER BY expires_at,card_id LIMIT 4`).bind(now).all<Removal>();
  for (const row of due.results) {
    await env.DB.prepare(`UPDATE reviewer_card_deletions SET state='purging',transition_id=?,updated_at=?
      WHERE removal_id=? AND state='hidden' AND expires_at<=?`).bind(crypto.randomUUID(), now, row.removal_id, now).run();
  }
  for (const state of ["hiding", "restoring", "purging"] as const) {
    const batch = await env.DB.prepare("SELECT * FROM reviewer_card_deletions WHERE state=? ORDER BY updated_at LIMIT 4").bind(state).all<Removal>();
    for (const row of batch.results) {
      await completeTransition(env, row, state).catch(async () => {
        await env.DB.prepare("UPDATE reviewer_card_deletions SET updated_at=? WHERE removal_id=? AND state=? AND transition_id IS ?")
          .bind(Date.now(), row.removal_id, state, row.transition_id).run();
      });
    }
  }
}
