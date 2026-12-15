import { moderationV2Enabled, moderationVisibilityEnabled } from "./moderation-v2";
import { conflict, exactlyOne, executeOperation, operation, replay, reserve, submit, uuid, type Target as ExecutionTarget } from "./moderation-execution";
import { pickLocale } from "./types";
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
  proposal_id: string|null;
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

async function targetOf(db: D1Database, card: string, reviewer: string, removalId: string | null = null) {
  if (!CARD_NUMBER.test(card)) throw new HttpError(404, "card_not_found");
  const target = await db.prepare(`SELECT c.id,${REQUIRES_AGE} AS requires_age,
      ${cardAuthorMemberSql("c")} AS author_member_id
    FROM cards c WHERE c.id=? AND c.provider=? AND
      (c.status IN ('approved','unlisted') OR c.approved_version_id IS NOT NULL OR (?3 IS NOT NULL AND EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.removal_id=?3 AND d.card_id=c.id AND d.provider=c.provider AND d.source_role_id=c.source_role_id)) OR EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id))`)
    .bind(Number(card), DEFAULT_PROVIDER, removalId).first<Target>();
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
  const body = await req.json().catch(() => null) as { operationId?: unknown; reason?: unknown; removalId?:unknown } | null;
  if (typeof body?.operationId !== "string" || (!UUID.test(body.operationId) || body.operationId === NIL_UUID)) {
    throw new HttpError(400, "invalid_arguments", undefined, { field: "operationId" });
  }
  return { removalId:body.removalId, operationId: body.operationId.toLowerCase(), reason: typeof body.reason === "string" ? body.reason.trim() : "" };
}

// Deleted cards retain the proposal's age floor even after the approved version disappears.
function removalAdmission(deletion:string,actor:string){
  return `NOT EXISTS(SELECT 1 FROM member_connections mc WHERE mc.provider=c.provider
      AND mc.external_id=CAST(c.author_num_id AS TEXT) AND mc.owner_member_id=${actor})
    AND NOT EXISTS(SELECT 1 FROM member_identities mi WHERE mi.provider=c.provider
      AND mi.external_id=CAST(c.author_num_id AS TEXT) AND mi.member_id=${actor})
    AND NOT EXISTS(SELECT 1 FROM moderation_proposals p WHERE p.id=${deletion}.proposal_id
      AND (p.author_member_id=${actor} OR p.author_member_id<>${cardAuthorMemberSql("c")}))
    AND (NOT (COALESCE(${REQUIRES_AGE},0) OR EXISTS(SELECT 1 FROM moderation_proposals p
      WHERE p.id=${deletion}.proposal_id AND (p.rating='R' OR EXISTS(SELECT 1 FROM card_report_groups g WHERE g.id=p.report_group_id AND g.restricted=1))) OR EXISTS(SELECT 1 FROM managed_work_access a
      WHERE a.provider=c.provider AND a.source_role_id=c.source_role_id AND a.access='unlisted'))
      OR EXISTS(SELECT 1 FROM members m WHERE m.id=${actor} AND m.age_verified_at IS NOT NULL AND m.country_region IS NOT 'CN'))`;
}

reviewerCardDeleteRoutes.get("/v1/review/cards/deleted", async c => {
  const member = await requireReviewer(c);
  const after = c.req.query("after");
  if (after && !CARD_NUMBER.test(after)) throw new HttpError(400, "invalid_arguments", undefined, { field: "after" });
  const canReviewAdult = (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt !== null;
  const v2=moderationV2Enabled(c.env);
  // Drive the join from the deletion queue, even on a large provider.
  const page = await c.env.DB.prepare(`SELECT d.*,c.names,
    (c.provider_public_blocked=0 AND EXISTS(SELECT 1 FROM managed_work_access a WHERE a.provider=d.provider
      AND a.source_role_id=d.source_role_id AND a.sync_state='complete' AND a.restriction='none'
      AND a.moderation_revision=a.confirmed_moderation_revision)
      AND NOT EXISTS(SELECT 1 FROM permanent_card_removals r WHERE r.provider=d.provider AND r.source_role_id=d.source_role_id AND r.removed=1)) restorable FROM reviewer_card_deletions d INDEXED BY reviewer_card_deletion_list CROSS JOIN cards c ON c.id=d.card_id AND c.provider=d.provider AND c.source_role_id=d.source_role_id
    WHERE d.state IN ('hiding','hidden','restoring','purging') AND d.card_id>?
      AND (NOT COALESCE(${REQUIRES_AGE},0) OR ?) AND ${cardAuthorMemberSql("c")}<>?3
      ${v2?"AND d.provider='"+DEFAULT_PROVIDER+"' AND "+removalAdmission("d","?3"):"AND (d.proposal_id IS NULL OR ("+removalAdmission("d","?3")+"))"}
    ORDER BY d.card_id LIMIT 51`).bind(Number(after ?? 0), Number(canReviewAdult), member.id).all<Removal & {names:string;restorable:number}>();
  const items = page.results.slice(0, 50);
  return c.json({ items: items.map(row => v2?{...publicRemoval(row),removalId:row.removal_id,
    name:pickLocale(JSON.parse(row.names),c.req.query('lang')??'zh-Hant'),
    canRestore:!!row.restorable&&row.state==='hidden'&&Number(row.expires_at)>Date.now()}:publicRemoval(row)),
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
  if(moderationVisibilityEnabled(c.env)||existing?.proposal_id){
    if(!existing||existing.proposal_id)conflict();
    return c.json(publicRemoval(existing,operationId),200,{"Cache-Control":"private, no-store"});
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

async function restorePrivate(env:Env,actor:string,card:number,id:string,raw:unknown){
  const removal=uuid(raw),db=env.DB;
  const key=await operation(actor,id,['restore',card,removal]);
  const prior=await replay(db,key);
  if(!prior){
    const row=await db.prepare(`SELECT d.state,d.expires_at,d.card_id,d.provider,d.source_role_id,a.work_id,
        a.epoch expected_epoch,NULL hosted_revision_id
      FROM reviewer_card_deletions d JOIN managed_work_access a ON a.provider=d.provider AND a.source_role_id=d.source_role_id
      JOIN cards c ON c.id=d.card_id AND c.provider=d.provider AND c.source_role_id=d.source_role_id
      WHERE d.removal_id=? AND d.card_id=? AND d.provider=?`)
      .bind(removal,card,DEFAULT_PROVIDER).first<ExecutionTarget & Pick<Removal,'state'|'expires_at'>>();
    if(!row)conflict();
    if(['purging','purged'].includes(row.state)||row.state==='hidden'&&Number(row.expires_at)<=Date.now()){
      throw new HttpError(410,'reviewer_card_deletion_expired');
    }
    if(row.state!=='hidden')conflict();
    const canRestore=await db.prepare(`SELECT 1 FROM reviewer_card_deletions d JOIN cards c ON c.id=d.card_id
      WHERE d.removal_id=?1 AND ${removalAdmission("d","?2")}`).bind(removal,actor).first();
    if(!canRestore)throw new HttpError(403,'forbidden');
    const now=Date.now();
    await submit(db,[
      db.prepare(`UPDATE reviewer_card_deletions SET state='restoring',transition_id=?,restore_reviewer_id=?,updated_at=?
        WHERE removal_id=? AND state='hidden' AND card_id=? AND expires_at>max(?,CAST(unixepoch('subsec')*1000 AS INTEGER))
        AND EXISTS(SELECT 1 FROM cards c WHERE c.id=reviewer_card_deletions.card_id
          AND c.provider=reviewer_card_deletions.provider AND c.source_role_id=reviewer_card_deletions.source_role_id
          AND c.provider_public_blocked=0 AND ${TARGET_ADMISSION} AND ${removalAdmission("reviewer_card_deletions","?2")})`)
        .bind(key.key,actor,now,removal,card,now,actor,actor,actor),exactlyOne(db),
      ...reserve(db,row,key,null,'restore',now,removal),
    ],key);
    await executeOperation(env,key.key);
  }
  const op=await replay(db,key);
  if(op?.error_code==='reviewer_card_deletion_expired')throw new HttpError(410,'reviewer_card_deletion_expired');
  if(!op||op.state==='failed')conflict();
  const result=await db.prepare(`SELECT d.* FROM reviewer_card_deletions d JOIN cards c ON c.id=d.card_id
    AND c.provider=d.provider AND c.source_role_id=d.source_role_id
    WHERE d.removal_id=?1 AND d.transition_id=?2 AND d.restore_reviewer_id=?3 AND ${removalAdmission("d","?3")}
      AND ${cardAuthorMemberSql("c")}<>?3 AND ${ACTIVE_HUMAN_REVIEWER}`)
    .bind(removal,key.key,actor,actor).first<Removal>();
  if(!result)throw new HttpError(403,'forbidden');
  return {...publicRemoval(result,id),removalId:removal,canRestore:false,...(result.state==='restored'?{access:'private'}:{})};
}

reviewerCardDeleteRoutes.post("/v1/review/cards/:card/restore", async c => {
  const member = await requireReviewer(c);
  const db = c.env.DB;
  const { operationId, removalId } = await requestBody(c.req);
  const target = await targetOf(db, c.req.param("card"), member.id,removalId!==undefined&&moderationV2Enabled(c.env)?uuid(removalId):null);
  if(removalId!==undefined){
    if(!moderationV2Enabled(c.env))conflict();
    const result=await restorePrivate(c.env,member.id,target.id,operationId,removalId);
    return c.json(result,result.state==='restored'?200:202,{"Cache-Control":"private, no-store"});
  }
  const replay = await db.prepare("SELECT * FROM reviewer_card_deletions WHERE transition_id=?").bind(operationId).first<Removal>();
  if (replay && (replay.card_id !== target.id || replay.restore_reviewer_id !== member.id)) {
    throw new HttpError(409, "reviewer_card_deletion_conflict");
  }
  if (replay && (replay.proposal_id||await db.prepare("SELECT 1 FROM moderation_operations WHERE operation_id=?").bind(operationId).first()))conflict();
  if (replay?.state === "restored") return c.json(publicRemoval(replay, operationId), 200, { "Cache-Control": "private, no-store" });
  if(moderationVisibilityEnabled(c.env)){
    if(!replay||replay.proposal_id)conflict();
    return c.json(publicRemoval(replay,operationId),200,{"Cache-Control":"private, no-store"});
  }
  const current = replay ?? await activeRemoval(db, target.id);
  if(current?.proposal_id)conflict();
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
    const batch = await env.DB.prepare(`SELECT * FROM reviewer_card_deletions d WHERE state=? AND (d.state='purging' OR
      (d.proposal_id IS NULL AND NOT EXISTS(SELECT 1 FROM moderation_operations o WHERE o.operation_id=d.transition_id))) ORDER BY updated_at LIMIT 4`).bind(state).all<Removal>();
    for (const row of batch.results) {
      await completeTransition(env, row, state).catch(async () => {
        await env.DB.prepare("UPDATE reviewer_card_deletions SET updated_at=? WHERE removal_id=? AND state=? AND transition_id IS ?")
          .bind(Date.now(), row.removal_id, state, row.transition_id).run();
      });
    }
  }
}
