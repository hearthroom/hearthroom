import { upstream } from "./upstream";
import { Hono } from "hono";
import { currentEditionId, matchesEdition, reportProposalAllowedSql } from "./card-reports";
import { coverState, type CoverFlags } from "./cover-sensitive";
import { requireReviewer } from "./members";
import { moderationV2Enabled } from "./moderation-v2";
import {
  conflict,
  exactlyOne,
  executeOperation,
  journal,
  operation,
  replay,
  reserve,
  submit,
  uuid,
  type Target,
} from "./moderation-execution";
import { DEFAULT_PROVIDER } from "./providers";
import { reviewerNames, UNSET_REVIEWER } from "./reviewer-name";
import { HttpError, pickLocale, type Env } from "./types";
export { reconcileModerationProposals } from "./moderation-execution";

type Action = "make_private" | "delete";
type Row = Target &
  CoverFlags & {
    id: string;
    action: Action;
    status: string;
    reason: string;
    author_note: string;
    version_id: string;
    created_by: string;
    created_at: number;
    decided_by: string | null;
    decided_at: number | null;
    decision_note: string | null;
    failure_code: string | null;
    names: string;
    background_url: string | null;
    eligible: number;
    version_changed: number;
    adult: number;
    rating: string | null;
    author_member_id: string;
  };
type Body = Record<string, unknown>;
const base = "/v1/moderation/proposals";
export const moderationProposalRoutes = new Hono<{ Bindings: Env }>();
const human = (member: string, adult: string) => `EXISTS(SELECT 1 FROM reviewers r JOIN members m ON m.id=r.member_id
  WHERE r.member_id=${member} AND r.revoked_at IS NULL AND NOT EXISTS(
    SELECT 1 FROM review_agents a WHERE a.member_id=r.member_id AND a.revoked_at IS NULL)
  AND (NOT (${adult}) OR (m.age_verified_at IS NOT NULL AND m.country_region IS NOT 'CN')))`;
const independent = (actor: string) => `w.member_id<>${actor}
 AND NOT EXISTS(SELECT 1 FROM member_connections mc WHERE mc.provider=c.provider AND mc.external_id=CAST(c.author_num_id AS TEXT)
   AND (mc.owner_member_id=${actor} OR mc.owner_member_id<>w.member_id))
 AND NOT EXISTS(SELECT 1 FROM member_identities mi WHERE mi.provider=c.provider AND mi.external_id=CAST(c.author_num_id AS TEXT) AND mi.member_id=${actor})`;
const adult = `(a.access='unlisted' OR c.rating IS 'R' OR v.rating IS 'R' OR EXISTS(
  SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending' AND s.rating='R'))`;
const joins = `JOIN works w ON w.source_provider=c.provider AND w.source_role_id=c.source_role_id
 JOIN managed_work_access a ON a.work_id=w.id AND a.provider=c.provider AND a.source_role_id=c.source_role_id`;
const versionJoin = (version: string) => `LEFT JOIN hosting_versions v ON v.version_id=${version} AND v.card_id=c.id
  AND v.work_id=w.id AND v.member_id=w.member_id AND v.provider=c.provider AND v.source_role_id=c.source_role_id`;
const current = (action: string) => `v.hosted_revision_id IS NOT NULL AND v.hosted_revision_id<>''
  AND v.state='approved' AND v.hosted_revision_id<>c.source_role_id
  AND ${matchesEdition("c", "v")}
  AND (${action}='delete' OR a.access IN ('public','unlisted'))
  AND NOT EXISTS(SELECT 1 FROM review_submissions s JOIN review_corrections x ON x.submission_id=s.id
    WHERE s.card_id=c.id AND x.state IN ('pending','applying') AND x.state<>'conflict')
  AND a.sync_state='complete' AND a.moderation_revision=a.confirmed_moderation_revision
  AND a.restriction='none' AND c.public_blocked=0 AND c.provider_public_blocked=0
  AND NOT EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.card_id=c.id AND d.state<>'restored')
  AND NOT EXISTS(SELECT 1 FROM permanent_card_removals r WHERE r.provider=c.provider AND r.source_role_id=c.source_role_id AND r.removed=1)`;
// Exact-number lookup only. Reuse the deletion checks for an approved seal.
// Keep ordinary private drafts, restored works and bulk browsing out of scope.
export const delistedCardLookup = `c.status='unshared' AND c.provider='${DEFAULT_PROVIDER}' AND EXISTS(
  SELECT 1 FROM (SELECT ? AS actor) viewer ${joins} ${versionJoin(currentEditionId("c"))}
  WHERE a.access='private' AND a.requires_review=1 AND a.moderation_reason IS NOT NULL
  AND ${independent("viewer.actor")} AND ${human("viewer.actor", adult)} AND ${current("'delete'")})`;
// Keep the bounded queue ahead of the provider-wide catalog in SQLite's join order.
const from = `FROM moderation_proposals p CROSS JOIN cards c ON c.id=p.card_id AND c.provider=p.provider AND c.source_role_id=p.source_role_id
 ${joins} ${versionJoin("p.version_id")} LEFT JOIN card_numbers n ON n.num=c.id`;
const restrictedGroup = (group: string) =>
  `EXISTS(SELECT 1 FROM card_report_groups rg WHERE rg.id=${group} AND rg.card_id=c.id AND rg.restricted=1)`;
const rated = `(p.rating IS 'R' OR ${adult} OR ${restrictedGroup("p.report_group_id")})`;
const allowed = `p.provider='${DEFAULT_PROVIDER}' AND p.author_member_id<>?1 AND ${independent("?1")} AND ${human("?1", rated)}`;
const eligible = `p.expected_epoch=a.epoch AND p.hosted_revision_id=v.hosted_revision_id AND p.author_member_id=w.member_id
  AND ${independent("p.created_by")} AND ${human("p.created_by", rated)} AND ${current("p.action")}`;
const select = `SELECT p.*,a.work_id,c.names,
  CASE WHEN c.status='approved' AND c.public_blocked=0 AND c.provider_public_blocked=0 AND a.sync_state='complete'
    AND a.access='public' AND c.approved_version_id=p.version_id THEN c.background_url END AS background_url,
  n.cover_author_sensitive,n.cover_review_sensitive,n.cover_review_url,
  (v.hosted_revision_id IS NOT p.hosted_revision_id OR NOT coalesce((${matchesEdition("c", "v")}),0)) AS version_changed,
  (${eligible}) AS eligible ${from} WHERE ${allowed}`;

function project(row: Row, actor: string, names: Map<string, string>, lang = "zh-Hant") {
  const mine = row.created_by === actor,
    pending = row.status === "pending";
  return {
    id: row.id,
    cardId: row.card_id,
    cardNumber: row.card_id,
    name: pickLocale(JSON.parse(row.names), lang),
    ...(row.background_url
      ? { coverUrl: row.background_url, coverSensitive: coverState(row, row.background_url).coverSensitive }
      : {}),
    action: row.action,
    status: row.status,
    reason: row.reason,
    authorNote: row.author_note,
    version: row.version_id,
    expectedEpoch: row.expected_epoch,
    createdBy: names.get(row.created_by) ?? UNSET_REVIEWER,
    createdByMe: mine,
    createdAt: row.created_at,
    ...(row.decided_by
      ? {
          decidedBy: names.get(row.decided_by) ?? UNSET_REVIEWER,
          decidedAt: row.decided_at,
          decisionNote: row.decision_note ?? "",
        }
      : {}),
    canApprove: pending && !mine && !!row.eligible,
    canReject: pending && !mine,
    canWithdraw: pending && mine,
    readOnlyReason: !pending
      ? (row.failure_code ?? row.status)
      : mine
        ? "own_proposal"
        : row.version_changed
          ? "version_changed"
          : !row.eligible
            ? "moderation_conflict"
            : undefined,
  };
}
export type Proposal = ReturnType<typeof project>;
async function read(db: D1Database, id: string, actor: string) {
  const row = await db
    .prepare(select + " AND p.id=?2")
    .bind(actor, id)
    .first<Row>();
  if (!row) throw new HttpError(403, "forbidden");
  return row;
}
export async function proposalById(db: D1Database, id: string, actor: string) {
  const row = await read(db, id, actor);
  return project(row, actor, await reviewerNames(db));
}
export async function proposalForCard(db: D1Database, cardId: number, actor: string) {
  const row = await db
    .prepare(select + " AND p.card_id=?2 AND p.status IN ('pending','applying')")
    .bind(actor, cardId)
    .first<Row>();
  return row ? project(row, actor, await reviewerNames(db)) : null;
}
export async function pendingProposals(db: D1Database, actor: string) {
  return db
    .prepare(`SELECT count(*) n ${from} WHERE p.status='pending' AND p.created_by<>?1 AND ${allowed}`)
    .bind(actor)
    .first<{ n: number }>();
}
moderationProposalRoutes.use(base + "/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  if (!moderationV2Enabled(c.env)) throw new HttpError(404, "not_found");
  await next();
});
moderationProposalRoutes.get(base, async (c) => {
  const { id } = await requireReviewer(c),
    db = c.env.DB;
  const { history, cursor, q = "", tag = "", lang } = c.req.query();
  const match = cursor?.match(/^(\d{1,16}):([\da-f-]{36})$/);
  if ((cursor && !match) || q.length > 100 || tag.length > 1000) throw new HttpError(400, "invalid_arguments");
  const tags = [
    ...new Set(
      tag
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
  const status =
    history === "1"
      ? "p.status IN ('applied','rejected','withdrawn','stale','failed')"
      : "p.status IN ('pending','applying')";
  const { results } = await db
    .prepare(
      select +
        ` AND ${status} AND (p.created_at,p.id)<(?2,?3)
    AND (?4='' OR CAST(p.card_id AS TEXT)=?4 OR instr(lower(c.names),lower(?4))>0)
    AND NOT EXISTS (SELECT 1 FROM json_each(?5) wanted WHERE NOT EXISTS (
      SELECT 1 FROM json_each(v.public_role,'$.tags') actual
      WHERE v.hosted_revision_id=p.hosted_revision_id AND actual.value=wanted.value))
    ORDER BY p.created_at DESC,p.id DESC LIMIT 31`,
    )
    .bind(id, match ? Number(match[1]) : Number.MAX_SAFE_INTEGER, match?.[2] ?? "", q.trim(), JSON.stringify(tags))
    .all<Row>();
  const names = await reviewerNames(db);
  return c.json({
    items: results.slice(0, 30).map((r) => project(r, id, names, lang)),
    ...(results.length > 30 ? { nextCursor: results[29].created_at + ":" + results[29].id } : {}),
  });
});
moderationProposalRoutes.get(base + "/:id", async (c) =>
  c.json(await proposalById(c.env.DB, c.req.param("id")!, (await requireReviewer(c)).id)),
);

async function assertEvidence(env: Env, revision: string | null) {
  if (!revision) conflict();
  try {
    await upstream.readSealedForReview(env, revision, DEFAULT_PROVIDER, "moderation");
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) conflict();
    throw new HttpError(503, "visibility_sync_pending");
  }
}
function invalid(): never {
  throw new HttpError(400, "invalid_arguments");
}
function field(value: unknown, max: number, required = false) {
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || (required && !value.trim()) || Array.from(value.trim()).length > max) invalid();
  return value.trim();
}
function expected(b: Body) {
  if (typeof b.expectedEpoch !== "number" || !Number.isSafeInteger(b.expectedEpoch) || b.expectedEpoch < 0) invalid();
  return { version: field(b.expectedVersion, 200, true), epoch: b.expectedEpoch };
}
function accepted(db: D1Database, op: string) {
  return db
    .prepare(
      `INSERT INTO ops_metrics(metric,operation,outcome,value) VALUES('moderation_proposal',?,'accepted',1)
    ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1`,
    )
    .bind(op);
}
moderationProposalRoutes.post(base, async (c) => {
  const { id: actor } = await requireReviewer(c),
    db = c.env.DB;
  const b = await c.req.json<Body>().catch(invalid);
  if (
    !b ||
    !Number.isSafeInteger(b.cardId) ||
    Number(b.cardId) <= 0 ||
    (b.action !== "make_private" && b.action !== "delete")
  )
    invalid();
  const { version, epoch } = expected(b),
    action = b.action,
    cardId = Number(b.cardId);
  const reason = field(b.reason, 500, true),
    note = field(b.authorNote, 200);
  const report = field(b.reportId, 200, b.reportId !== undefined),
    group = field(b.reportGroupId, 200, b.reportGroupId !== undefined);
  if (Boolean(report) !== Boolean(group)) invalid();
  const key = await operation(actor, uuid(b.operationId), [
    "propose",
    cardId,
    version,
    epoch,
    action,
    reason,
    note,
    report,
    group,
  ]);
  const prior = await replay(db, key);
  if (prior?.proposal_id) return c.json(await proposalById(db, prior.proposal_id, actor), 201);
  const reportCheck = reportProposalAllowedSql({
    reportId: "?6",
    groupId: "?7",
    actorId: "?1",
    cardId: "c.id",
    versionId: "v.version_id",
  });
  const source = `FROM cards c ${joins} ${versionJoin("?2")} WHERE c.id=?3 AND c.provider=?4 AND a.epoch=?5
    AND (?6='' OR (${reportCheck})) AND ${current("?8")}`;
  const args = [actor, version, cardId, DEFAULT_PROVIDER, epoch, report, group, action];
  const t = await db
    .prepare(
      `SELECT c.provider,c.source_role_id,c.id card_id,w.id work_id,w.member_id author_member_id,
    a.epoch expected_epoch,v.hosted_revision_id,${independent("?1")} independent,${human("?1", adult)} age_ok ${source}`,
    )
    .bind(...args)
    .first<Target & { author_member_id: string; age_ok: number; independent: number }>();
  if (!t) conflict();
  if (!t.independent) throw new HttpError(403, "forbidden");
  if (!t.age_ok) throw new HttpError(403, "age_verification_required");
  await assertEvidence(c.env, t.hosted_revision_id);
  const id = crypto.randomUUID(),
    now = Date.now();
  await submit(
    db,
    [
      db
        .prepare(
          `INSERT INTO moderation_proposals(id,provider,source_role_id,card_id,author_member_id,version_id,expected_epoch,
      action,reason,author_note,created_by,operation_id,created_at,hosted_revision_id,rating,report_id,report_group_id)
      SELECT ?9,c.provider,c.source_role_id,c.id,w.member_id,v.version_id,a.epoch,?8,?10,?11,?1,?12,?13,v.hosted_revision_id,
        CASE WHEN ${adult} OR ${restrictedGroup("?7")} THEN 'R' ELSE c.rating END,NULLIF(?6,''),NULLIF(?7,'')
      ${source} AND ${independent("?1")} AND w.member_id=?14 AND w.id=?15 AND v.hosted_revision_id=?16 AND ${human("?1", adult)}`,
        )
        .bind(...args, id, reason, note, key.id, now, t.author_member_id, t.work_id, t.hosted_revision_id),
      exactlyOne(db),
      ...journal(db, t, key, id, "propose", now),
      accepted(db, "propose"),
    ],
    key,
  );
  return c.json(await proposalById(db, (await replay(db, key))!.proposal_id!, actor), 201);
});

for (const route of ["decision", "withdraw"] as const) {
  moderationProposalRoutes.post(base + "/:id/" + route, async (c) => {
    const { id: actor } = await requireReviewer(c),
      db = c.env.DB,
      id = c.req.param("id")!;
    const b = await c.req.json<Body>().catch(invalid);
    if (!b) invalid();
    const withdraw = route === "withdraw",
      decision = withdraw ? "withdraw" : b.decision;
    if (!withdraw && decision !== "reject" && decision !== "approve") invalid();
    const approve = decision === "approve",
      note = withdraw ? "" : field(b.note, 500),
      target = withdraw ? null : expected(b);
    const key = await operation(actor, uuid(b.operationId), [route, id, decision, note, target]);
    const row = await read(db, id, actor);
    if (await replay(db, key)) return c.json(await proposalById(db, id, actor), approve ? 202 : 200);
    if (withdraw !== (row.created_by === actor)) throw new HttpError(403, "forbidden");
    if (
      row.status !== "pending" ||
      (target && (target.version !== row.version_id || target.epoch !== row.expected_epoch)) ||
      (approve && !row.eligible)
    )
      conflict();
    if (approve) await assertEvidence(c.env, row.hosted_revision_id);
    const now = Date.now();
    await submit(
      db,
      [
        db
          .prepare(
            `UPDATE moderation_proposals SET status=?3,decided_by=?1,decided_at=?4,decision_note=?5,decision_operation_id=?6
        WHERE id=?2 AND status='pending' AND EXISTS(SELECT 1 ${from} WHERE p.id=?2 AND ${allowed}
          AND p.created_by${withdraw ? "=" : "<>"}?1 ${approve ? " AND " + eligible : ""})`,
          )
          .bind(actor, id, approve ? "applying" : withdraw ? "withdrawn" : "rejected", now, note, key.id),
        exactlyOne(db),
        ...(approve ? reserve(db, row, key, id, row.action, now) : journal(db, row, key, id, String(decision), now)),
        accepted(db, String(decision)),
      ],
      key,
    );
    const result = await proposalById(db, id, actor);
    if (approve) c.executionCtx.waitUntil(executeOperation(c.env, key.key));
    return c.json(result, approve ? 202 : 200);
  });
}
