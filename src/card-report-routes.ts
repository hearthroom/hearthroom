import { moderationV2Enabled } from "./moderation-v2";
import { reviewerNames, staffLabel } from "./reviewer-name";
import { bumpOp } from "./ops-metrics";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { isCardReportReason } from "../shared/card-reports";
import { allowsCoverControls } from "../shared/tag-catalog";
import { auditStmt } from "./audit";
import {
  cardReportDetail, cardReportQueue, cardReportStats, claimCardReports, closeCardReports,
  configuredReportReasons, myCardReports, submitCardReport, reportOptions, reportReviewerMayRead,
} from "./card-reports";
import { CARD_NUMBER, readAccessCard, isAdult } from "./cards";
import { assertRegionCard, cardAuthorMemberSql, memberNsfw, requireMember, requireReviewer, viewerAllowsNsfw, type Member } from "./members";
import { operationOf } from "./moderation";
import { communityAdmin, requireCommunityAdmin } from "./staff";
import { HttpError, type Env } from "./types";
import { upstream } from "./upstream";
import { currentCardAccess } from "./work-read";

type Ctx = Context<{ Bindings: Env }>;
const staffPath = "/v1/moderation/card-reports";
const cardPath = "/v1/cards/:id/reports";
const minePath = "/v1/me/card-reports";
const DAY = 86_400_000;
export const cardReportRoutes = new Hono<{ Bindings: Env }>();

for (const path of [cardPath, minePath, staffPath, staffPath + "/*"]) {
  cardReportRoutes.use(path, async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
}
cardReportRoutes.use(cardPath, bodyLimit({ maxSize: 8192 }));

async function reportCard(c: Ctx, actor: Member | null) {
  const id = c.req.param("id") ?? "";
  if (!CARD_NUMBER.test(id)) throw new HttpError(404, "card_report_unavailable");
  const {row,policy} = await readAccessCard(c.env.DB,id,undefined,true);
  if (!row || row.public_blocked || !["approved", "unlisted"].includes(row.status)) throw new HttpError(404, "card_report_unavailable");
  const access = await currentCardAccess(c.env, row, "detail",policy);
  if (!access.reachable) throw new HttpError(404, "card_report_unavailable");
  if (isAdult(row) || access.access === "unlisted") {
    await assertRegionCard(c, { rating: "R" });
    if (!(await viewerAllowsNsfw(c, { card: true }))) throw new HttpError(403, "adult_content");
  }
  if (actor && (
    (actor.provider === row.provider && actor.externalId === row.author_num_id) ||
    !!await c.env.DB.prepare(`SELECT 1 FROM cards c WHERE c.id=? AND ${cardAuthorMemberSql("c")}=?`).bind(row.id, actor.id).first()
  )) throw new HttpError(403, "card_report_own_card");

  let names = row.names;
  let tags = JSON.parse(row.tags) as string[];
  let version = "approved:" + (row.approved_version_id ?? (row.reviewed_hash || row.approved_hosted_role_id || row.source_role_id));
  if (access.access === "unlisted") {
    // URL sharing reads the live source. Use the same public view, with no owner credentials.
    const role = await upstream.fetchRole(c.env, access.shareRoleId, row.provider as Member["provider"]);
    if (role.roleId !== row.source_role_id || role.authorNumId !== row.author_num_id) throw new HttpError(503, "visibility_provider_unavailable");
    const fingerprint = role.revisionHash || role.contentHash;
    if (!fingerprint) throw new HttpError(503, "card_report_version_unavailable");
    version = "link:" + fingerprint;
    names = JSON.stringify(role.names);
    tags = role.tags;
  }
  return { id: Number(row.id), names, restricted: isAdult(row) || access.access === "unlisted", version, approvedVersion: row.approved_version_id,
    reviewedHash: row.reviewed_hash, status: row.status, bindEvidence: moderationV2Enabled(c.env),
    reasons: configuredReportReasons(allowsCoverControls(tags)) };
}

function offsetOf(c: Ctx) {
  const offset = Number(c.req.query("offset") ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 30_000) throw new HttpError(400, "invalid_arguments");
  return offset;
}

function textOf(raw: unknown, limit: number) {
  if (raw == null) return "";
  if (typeof raw !== "string" || Array.from(raw).length > limit) throw new HttpError(400, "invalid_arguments");
  return raw.trim();
}
async function bodyOf(c: Ctx): Promise<Record<string, unknown>> {
  const value: unknown = await c.req.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "invalid_arguments");
  return value as Record<string, unknown>;
}

cardReportRoutes.get(cardPath, async c => {
  const member = c.req.header("Authorization") ? await requireMember(c) : null;
  return c.json(await reportOptions(c.env.DB, await reportCard(c, member), member?.id ?? null));
});

cardReportRoutes.post(cardPath, async c => {
  const member = await requireMember(c);
  const b = await bodyOf(c);
  if (!isCardReportReason(b.reason)) throw new HttpError(400, "invalid_arguments");
  const note = textOf(b.note, 500);
  if (b.reason === "other" && !note) throw new HttpError(400, "card_report_note_required");
  const operationId = operationOf(b.operationId);
  if (typeof b.versionToken !== "string" || !/^[a-f0-9]{64}$/.test(b.versionToken)) throw new HttpError(400, "invalid_arguments");
  const card = await reportCard(c, member);
  const result = await submitCardReport(c.env.DB, { card, actorId: member.id, reason: b.reason, note, version: b.versionToken, operationId, now: Date.now() });
  return c.json(result, result.replay ? 200 : 201);
});

cardReportRoutes.get(minePath, async c => c.json(await myCardReports(c.env.DB, (await requireMember(c)).id, offsetOf(c))));

const staffNames = (c: Ctx) => moderationV2Enabled(c.env) ? reviewerNames(c.env.DB) : undefined;

async function mayReviewRestricted(c: Ctx, actorId: string) {
  if (moderationV2Enabled(c.env)) {
    return !!await c.env.DB.prepare("SELECT 1 FROM members WHERE id=? AND age_verified_at IS NOT NULL AND country_region IS NOT 'CN'").bind(actorId).first();
  }
  return (await memberNsfw(c.env.DB, actorId)).ageVerifiedAt !== null;
}

cardReportRoutes.use(staffPath, async (c, next) => {
  await next();
  await bumpOp(c.env.DB, "card_report_requests", "queue", c.res.status < 400 ? "success" : c.res.status < 500 ? "denied" : "error");
});

cardReportRoutes.get(staffPath, async c => {
  const actor = await requireReviewer(c);
  const tab = c.req.query("tab") ?? "open";
  const sort = c.req.query("sort") ?? "priority";
  const reason = c.req.query("reason");
  if (!["open", "mine", "closed", "overdue"].includes(tab) || !["priority", "count", "received"].includes(sort)
    || (reason !== undefined && !isCardReportReason(reason))) throw new HttpError(400, "invalid_arguments");
  return c.json(await cardReportQueue(c.env.DB, actor.id, { tab, sort, q: c.req.query("q"), reason: (reason ?? null) as ReturnType<typeof configuredReportReasons>[number] | null, now: Date.now(), offset: offsetOf(c), allowAdult: await mayReviewRestricted(c, actor.id) }, await staffNames(c)));
});

cardReportRoutes.get(staffPath + "/stats", async c => {
  const actor = await requireReviewer(c);
  return c.json(await cardReportStats(c.env.DB, actor.id, Date.now(), moderationV2Enabled(c.env)));
});
cardReportRoutes.get(staffPath + "/count", async c => {
  const actor = await requireReviewer(c);
  const row = await c.env.DB.prepare(`SELECT COUNT(*) AS pending FROM card_report_groups g
    WHERE closed_at IS NULL AND ${reportReviewerMayRead}`).bind(actor.id).first<{ pending: number }>();
  return c.json({ pending: row?.pending ?? 0 });
});

async function readSla(db: D1Database) {
  const { results } = await db.prepare("SELECT reason,hours FROM card_report_sla").all<{ reason: string; hours: number }>();
  return Object.fromEntries(results.map(row => [row.reason, row.hours]));
}

cardReportRoutes.get(staffPath + "/settings", async c => {
  await requireReviewer(c);
  return c.json({ hours: await readSla(c.env.DB), canEdit: await communityAdmin(c) });
});

cardReportRoutes.put(staffPath + "/settings", async c => {
  const actor = await requireReviewer(c);
  await requireCommunityAdmin(c);
  const b = await bodyOf(c);
  const auditOperation = operationOf(b.operationId);
  const { minor, other } = b;
  if (typeof minor !== "number" || typeof other !== "number" ||
    [minor, other].some(h => !Number.isInteger(h) || h < 1 || h > 720)) throw new HttpError(400, "invalid_settings");
  const db = c.env.DB;
  const now = Date.now();
  const auditId = crypto.randomUUID();
  const patch = JSON.stringify({ minor, other });
  await db.batch([
    db.prepare(`INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,before_json,after_json,operation_id,created_at)
      VALUES (?,'card_report','sla',?,'human','set_sla',(SELECT json_group_object(reason,hours) FROM card_report_sla),?,?,?)
      ON CONFLICT(actor_member_id,operation_id) DO NOTHING`).bind(auditId, actor.id, patch, auditOperation, now),
    db.prepare(`UPDATE card_report_sla SET hours=IIF(reason='minor',?,?)
      WHERE EXISTS(SELECT 1 FROM audit_log WHERE id=?)`).bind(minor, other, auditId),
  ]);
  const recorded = await db.prepare("SELECT action,after_json FROM audit_log WHERE actor_member_id=? AND operation_id=?")
    .bind(actor.id, auditOperation).first<{ action: string; after_json: string }>();
  if (recorded?.action !== "set_sla" || recorded.after_json !== patch) throw new HttpError(409, "card_report_operation_conflict");
  return c.json({ hours: await readSla(db), canEdit: true });
});

const csv = (v: unknown) => {
  const value = String(v ?? "");
  // Neutralize spreadsheet formulas, including cells with leading whitespace.
  return '"' + (/^\s*[=+@-]/.test(value) ? "'" : "") + value.replaceAll('"', '""') + '"';
};

cardReportRoutes.post(staffPath + "/export", async c => {
  const actor = await requireReviewer(c);
  const b = await bodyOf(c);
  const now = Date.now();
  const from = b.from;
  const to = b.to;
  if (typeof from !== "number" || typeof to !== "number" || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
    from < 0 || to <= from || to - from > 31 * DAY || to > now + DAY) throw new HttpError(400, "invalid_arguments");
  const includeCode = b.includeCode === true;
  if (includeCode) await requireCommunityAdmin(c);
  const db = c.env.DB;
  const { results } = await db.prepare(`SELECT g.id,g.card_id,r.reason,
    ${includeCode ? "1" : "COUNT(*)"} AS count,
    ${includeCode ? "r.created_at" : "MIN(r.created_at)"} AS received_at,g.claimed_at,m.handle,g.closed_at,g.result,g.disposition,
    MAX(r.due_at<=g.closed_at) AS overdue${includeCode ? ",r.reporter_code" : ""}${moderationV2Enabled(c.env) ? ",g.assigned_to AS staffId" : ""}
    FROM card_report_groups g CROSS JOIN card_reports r ON r.group_id=g.id LEFT JOIN members m ON m.id=g.assigned_to
    WHERE g.closed_at>=? AND g.closed_at<? AND ${reportReviewerMayRead} GROUP BY g.id,${includeCode ? "r.id" : "r.reason"} ORDER BY g.closed_at,g.id LIMIT 5001`)
    .bind(from, to, actor.id).all();
  if (results.length > 5000) throw new HttpError(400, "card_report_export_range");
  const names = await staffNames(c);
  const headers = ["id", "card_id", "reason", "count", "received_at", "claimed_at", "handler", "closed_at", "result", "disposition", "overdue"];
  if (includeCode) headers.push("reporter_code");
  await auditStmt(db, { subjectKind: "card_report", subjectId: "export", actorMemberId: actor.id, actorKind: "human",
    action: "export", after: { from, to, includeCode, rows: results.length }, operationId: crypto.randomUUID(), now }).run();
  return c.text([headers.join(","), ...results.map(({staffId,...row}) => {
    if (names) row.handle = staffLabel(names,staffId as string | null,null);
    return Object.values(row).map(csv).join(",");
  })].join("\r\n"), 200, {
    "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="card-reports.csv"',
  });
});

cardReportRoutes.get(staffPath + "/by-card/:cardId", async c => {
  const actor = await requireReviewer(c);
  const id = c.req.param("cardId") ?? "";
  if (!CARD_NUMBER.test(id)) throw new HttpError(404, "card_report_not_found");
  return c.json(await cardReportDetail(c.env.DB, actor.id, { cardId: Number(id) }, await mayReviewRestricted(c, actor.id), offsetOf(c), await staffNames(c), c.env));
});

cardReportRoutes.get(staffPath + "/:id", async c => {
  const actor = await requireReviewer(c);
  const group = await cardReportDetail(c.env.DB, actor.id, { groupId: c.req.param("id")! }, await mayReviewRestricted(c, actor.id), offsetOf(c), await staffNames(c), c.env);
  if (!group) throw new HttpError(404, "card_report_not_found");
  return c.json(group);
});

cardReportRoutes.post(staffPath + "/:id/claim", async c => {
  const actor = await requireReviewer(c);
  const { operationId, revision } = await bodyOf(c);
  if (revision !== undefined && (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)) throw new HttpError(400, "invalid_arguments");
  const operation = revision === undefined ? "claim" : "takeover";
  try {
    const result = await claimCardReports(c.env.DB, c.req.param("id")!, actor.id, operationOf(operationId), Date.now(), await mayReviewRestricted(c, actor.id), await staffNames(c), revision, c.env);
    await bumpOp(c.env.DB, "card_report_requests", operation, "success");
    return c.json(result);
  } catch (error) {
    await bumpOp(c.env.DB, "card_report_requests", operation, error instanceof HttpError ? "denied" : "error");
    throw error;
  }
});

cardReportRoutes.post(staffPath + "/:id/close", async c => {
  const actor = await requireReviewer(c);
  const b = await bodyOf(c);
  const { result, revision } = b;
  const note = textOf(b.note, 2000);
  const message = textOf(b.message, 180);
  if (!note || (result !== "upheld" && result !== "dismissed") || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) throw new HttpError(400, "invalid_arguments");
  return c.json(await closeCardReports(c.env.DB, {
    groupId: c.req.param("id")!, actorId: actor.id, operationId: operationOf(b.operationId),
    now: Date.now(), revision, result, note, message, allowAdult: await mayReviewRestricted(c, actor.id),
  }, await staffNames(c)));
});
