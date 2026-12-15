import { staffLabel, type ReviewerNames } from "./reviewer-name";
import { staffSearch } from "./moderation-search";
import { CARD_REPORT_REASONS, type CardReportReason } from "../shared/card-reports";
import { allowsCoverControls } from "../shared/tag-catalog";
import { cardAuthorMemberSql } from "./members";
import { HttpError, type Env } from "./types";
import { getCard } from "./cards";
import { currentCardAccess } from "./work-read";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DAILY_LIMIT = 10;
const PAGE = 30;

export interface ReportCard {
  id: number;
  names: string;
  restricted: boolean;
  reviewedHash: string;
  version: string;
  approvedVersion: string | null;
  bindEvidence?: boolean;
  status: string;
  reasons: readonly CardReportReason[];
}

type Receipt = { id: string; createdAt: number; reason: CardReportReason };
type Group = {
  id: string; card_id: number; names: string; restricted: number; created_at: number; due_at: number;
  priority: number; count: number; revision: number; assigned_to: string | null; claimed_at: number | null;
  closed_at: number | null; result: string | null; disposition: string | null; internal_note: string | null;
  public_message: string | null; operation_id: string | null; assignee?: string | null; assigned?: number; previous?: number;
};
type ReportDetail = {
  id: string; version?: string; reason: CardReportReason; note: string; reporterCode: string; source: string; createdAt: number; dueAt: number;
};

const nameOf = (raw: string): Record<string, string> => JSON.parse(raw);
const receipt = ({ id, createdAt, reason }: Receipt): Receipt => ({ id, createdAt, reason });

async function versionToken(version: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(version));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function reportOptions(db: D1Database, card: ReportCard, actorId: string | null) {
  const { results } = actorId ? await db.prepare(`SELECT id, reason, created_at AS createdAt FROM card_reports
    WHERE reporter=? AND card_id=? AND version=? ORDER BY created_at DESC`)
    .bind(actorId, card.id, card.version).all<Receipt>() : { results: [] };
  return { reasons: card.reasons, reported: results, versionToken: await versionToken(card.version) };
}

export async function submitCardReport(db: D1Database, input: {
  card: ReportCard; actorId: string; reason: CardReportReason; note: string; version: string; operationId: string; now: number;
}) {
  const { card, actorId, reason, note, operationId, now } = input;
  const byOperation = () => db.prepare(`SELECT id, card_id, reason, note, created_at AS createdAt FROM card_reports WHERE reporter=? AND operation_id=?`)
    .bind(actorId, operationId).first<Receipt & { card_id: number; note: string }>();
  const replay = (row: Awaited<ReturnType<typeof byOperation>>) => {
    if (!row) return null;
    if (row.card_id !== card.id || row.reason !== reason || row.note !== note) throw new HttpError(409, "card_report_operation_conflict");
    return { ...receipt(row), replay: true };
  };
  const recorded = replay(await byOperation());
  if (recorded) return recorded;
  if (input.version !== await versionToken(card.version)) throw new HttpError(409, "card_report_card_changed");
  if (!card.reasons.includes(reason)) throw new HttpError(400, "card_report_reason_unavailable");

  const groupId = crypto.randomUUID();
  const reportId = crypto.randomUUID();
  // A statement and its trigger commit together, including the receipt and the SLA snapshot.
  const admission = `EXISTS(SELECT 1 FROM cards WHERE id=?1 AND status=?2 AND approved_version_id IS ?3 AND (?3 IS NOT NULL OR reviewed_hash IS ?14) AND public_blocked=0)
    AND NOT EXISTS(SELECT 1 FROM card_reports WHERE reporter=?4 AND card_id=?1 AND version=?5 AND reason=?6)
    AND NOT EXISTS(SELECT 1 FROM card_reports WHERE reporter=?4 AND operation_id=?7)
    AND NOT EXISTS(SELECT 1 FROM card_reports WHERE reporter=?4 AND created_at>?8 LIMIT 1 OFFSET ${DAILY_LIMIT - 1})`;
  const guard = [card.id, card.status, card.approvedVersion, actorId, card.version, reason, operationId, now - DAY] as const;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("card-report-code:" + actorId));
  const code = Array.from(new Uint8Array(bytes).slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
  // Preserve the identity of this approved edition inside the admission transaction.
  // A link fingerprint alone cannot establish a sealed revision.
  const bindVersion = card.bindEvidence && card.version.startsWith("approved:");
  const [, insert] = await db.batch<Receipt>([
    db.prepare(`INSERT INTO card_report_groups(id,card_id,provider,source_role_id,author_num_id,names,restricted,created_at,due_at)
      SELECT ?9,?1,c.provider,c.source_role_id,c.author_num_id,?10,?11,?12,?12+(SELECT hours FROM card_report_sla WHERE reason=?13)*${HOUR}
      FROM cards c WHERE c.id=?1 AND ${admission} ON CONFLICT(card_id) WHERE closed_at IS NULL
      DO UPDATE SET restricted=MAX(card_report_groups.restricted,excluded.restricted)`)
      .bind(...guard, groupId, card.names, Number(card.restricted), now, reason === "minor" ? "minor" : "other", card.reviewedHash),
    db.prepare(`INSERT INTO card_reports(id,group_id,card_id,reporter,operation_id,reporter_code,version,reason,note,created_at,due_at${bindVersion ? ",version_id,hosted_revision_id" : ""})
      SELECT ?9,g.id,?1,?4,?7,?10,?5,?6,?11,?12,?12+(SELECT hours FROM card_report_sla WHERE reason=?13)*${HOUR}
      ${bindVersion ? `,COALESCE(?3,''),v.hosted_revision_id` : ""}
      FROM card_report_groups g
      ${bindVersion ? `LEFT JOIN hosting_versions v ON v.version_id=?3 AND v.provider=g.provider AND v.card_id=g.card_id
        AND v.source_role_id=g.source_role_id AND v.state='approved' AND v.hosted_revision_id IS NOT NULL
        AND v.hosted_revision_id=(SELECT approved_hosted_role_id FROM cards WHERE id=g.card_id)` : ""}
      WHERE g.card_id=?1 AND g.closed_at IS NULL AND ${admission}
      RETURNING id, reason, created_at AS createdAt`)
      .bind(...guard, reportId, code, note, now, reason === "minor" ? "minor" : "other", card.reviewedHash),
  ]);
  if (insert.results[0]) return { ...receipt(insert.results[0]), replay: false };
  const concurrent = replay(await byOperation());
  if (concurrent) return concurrent;
  if ((await reportOptions(db, card, actorId)).reported.some(r => r.reason === reason)) {
    throw new HttpError(409, "card_report_duplicate");
  }
  if (await db.prepare("SELECT 1 FROM card_reports WHERE reporter=? AND created_at>? LIMIT 1 OFFSET ?")
    .bind(actorId, now - DAY, DAILY_LIMIT - 1).first()) throw new HttpError(429, "card_report_rate_limited");
  throw new HttpError(409, "card_report_card_changed");
}

export async function myCardReports(db: D1Database, actorId: string, offset: number) {
  const { results } = await db.prepare(`SELECT r.id,r.card_id AS cardId,r.reason,r.created_at AS createdAt,
    g.names,g.result,g.closed_at AS closedAt,g.public_message AS message
    FROM card_reports r CROSS JOIN card_report_groups g ON g.id=r.group_id
    WHERE r.reporter=? ORDER BY r.created_at DESC,r.id LIMIT ? OFFSET ?`)
    .bind(actorId, PAGE + 1, offset).all<{ names: string } & Record<string, unknown>>();
  return { items: results.slice(0, PAGE).map(row => ({ ...row, names: nameOf(row.names) })), hasNext: results.length > PAGE };
}

type Presentation = { id: number; rating: string | null; background_url: string | null; tags: string; cover_author_sensitive: number; cover_review_sensitive: number };
const isRestricted = (group: Group, current?: Presentation) => group.restricted !== 0 || current?.rating === "R";
async function currentCards(db: D1Database, ids: number[]) {
  const { results } = await db.prepare(`SELECT c.id,c.rating,c.background_url,c.tags,
    n.cover_author_sensitive,n.cover_review_sensitive
    FROM json_each(?) CROSS JOIN cards c ON c.id=json_each.value
    LEFT JOIN card_numbers n ON n.provider=c.provider AND n.source_role_id=c.source_role_id`).bind(JSON.stringify(ids)).all<Presentation>();
  return new Map(results.map(row => [row.id, row]));
}
function groupSummary(g: Group, actorId: string, current?: Presentation, allowAdult = false, names?: ReviewerNames, now = Date.now()) {
  const restricted = isRestricted(g, current);
  const display = !restricted || allowAdult;
  const artwork = display && !restricted && current && !current.cover_author_sensitive && !current.cover_review_sensitive
    && !allowsCoverControls(JSON.parse(current.tags)) ? current.background_url ?? "" : "";
  const assigned = g.closed_at ? g.assigned_to !== null : g.assigned === 1;
  return {
    id: g.id, cardId: g.card_id, names: display ? nameOf(g.names) : {}, artwork,
    coverSensitive: !display || !!(current?.cover_author_sensitive || current?.cover_review_sensitive), count: g.count, restricted: !display,
    createdAt: g.created_at, dueAt: g.due_at, priority: Boolean(g.priority), revision: g.revision,
    formerHandler: !!g.previous && g.assigned_to !== actorId,
    canTakeOver: display && assigned && !g.closed_at && g.assigned_to !== actorId && g.due_at <= now && !g.previous,
    claimedAt: g.claimed_at, closedAt: g.closed_at, result: g.result, disposition: g.disposition,
    assignee: assigned ? staffLabel(names, g.assigned_to, g.assignee ?? null) : null, assigned, mine: assigned && g.assigned_to === actorId,
  };
}
export const reportReviewerMayRead = `${cardAuthorMemberSql("g")}<>?`;
const restrictedNow = `(g.restricted=1 OR EXISTS(SELECT 1 FROM cards c WHERE c.id=g.card_id AND c.rating='R'))`;
const ageGate = `(? OR NOT ${restrictedNow})`;
const activeAssignment = (v2: boolean, actor = "g.assigned_to") => `EXISTS(SELECT 1 FROM reviewers r
  WHERE r.member_id=${actor} AND r.revoked_at IS NULL
    AND r.member_id<>${cardAuthorMemberSql("g")}
    AND NOT EXISTS(SELECT 1 FROM review_agents a WHERE a.member_id=r.member_id AND a.revoked_at IS NULL)
    AND (NOT ${restrictedNow} OR EXISTS(SELECT 1 FROM members m WHERE m.id=r.member_id AND m.age_verified_at IS NOT NULL
      ${v2 ? "AND m.country_region IS NOT 'CN'" : ""})))`;
const previousHandler = `EXISTS(SELECT 1 FROM audit_log a WHERE a.subject_kind='card_report' AND a.subject_id=g.id
  AND a.action IN ('claimed','reclaimed') AND ? IN (a.actor_member_id,json_extract(a.before_json,'$.assignedTo')))`;
const staffProjection = (v2: boolean) => `SELECT g.*,CASE WHEN g.closed_at IS NULL AND g.assigned_to IS NOT NULL THEN ${previousHandler} ELSE 0 END AS previous,m.handle AS assignee,${activeAssignment(v2)} AS assigned
  FROM card_report_groups g LEFT JOIN members m ON m.id=g.assigned_to`;

export async function cardReportQueue(db: D1Database, actorId: string, input: {
  tab: string; q?: string; sort: string; reason: CardReportReason | null; now: number; offset: number; allowAdult: boolean;
}, names?: ReviewerNames) {
  const { tab, sort, reason, now, offset } = input;
  const state = tab === "closed" ? "g.closed_at IS NOT NULL"
    : tab === "overdue" ? "g.closed_at IS NULL AND g.due_at<=?"
    : "g.closed_at IS NULL AND g.due_at>?" + (tab === "mine" ? " AND g.assigned_to=? AND " + activeAssignment(!!names) : "");
  const filter = reason ? "AND EXISTS(SELECT 1 FROM card_reports r WHERE r.group_id=g.id AND reason=?)" : "";
  const search = staffSearch("report", input.q, "", input.allowAdult ? "" : "NOT " + restrictedNow);
  const sortBy = tab === "closed" ? "g.closed_at DESC, g.id"
    : tab === "overdue" ? "g.due_at, g.id"
    : sort === "received" ? "g.priority DESC, g.created_at, g.id"
    : "g.priority DESC, g.count DESC, g.created_at, g.id";
  const { results } = await db.prepare(`${staffProjection(!!names)} WHERE ${state} AND ${reportReviewerMayRead} ${filter}${search.sql} ORDER BY ${sortBy} LIMIT ? OFFSET ?`)
    .bind(actorId, ...(tab === "closed" ? [] : [now]), ...(tab === "mine" ? [actorId] : []), actorId, ...(reason ? [reason] : []), ...search.args, PAGE + 1, offset)
    .all<Group>();
  const groups = results.slice(0, PAGE);
  const presentation = groups.length ? await currentCards(db, groups.map(g => g.card_id)) : new Map<number, Presentation>();
  const breakdown = groups.length ? (await db.prepare(`SELECT group_id,reason,COUNT(*) AS count,
    (SELECT COUNT(DISTINCT reporter) FROM card_reports other WHERE other.group_id=r.group_id) AS players
    FROM card_reports r WHERE group_id IN (SELECT value FROM json_each(?)) GROUP BY group_id,reason`)
    .bind(JSON.stringify(groups.map(g => g.id))).all<{ group_id: string; reason: CardReportReason; count: number; players: number }>()).results : [];
  return {
    items: groups.map(g => {
      const reasons = breakdown.filter(row => row.group_id === g.id);
      return { ...groupSummary(g, actorId, presentation.get(g.card_id), input.allowAdult, names, now), players: reasons[0]?.players ?? 0, reasons: reasons.map(({ reason, count }) => ({ reason, count })) };
    }),
    hasNext: results.length > PAGE,
  };
}

export async function cardReportStats(db: D1Database, actorId: string, now: number, v2 = false) {
  const [open, recent, closed] = await Promise.all([
    db.prepare(`SELECT COUNT(*) FILTER(WHERE due_at>?1) AS pending,COALESCE(SUM(priority),0) AS priority,
      COUNT(*) FILTER(WHERE due_at>?1 AND assigned_to=?3 AND ${activeAssignment(v2)}) AS mine,
      COALESCE(SUM(due_at>?1 AND due_at<=?2),0) AS dueSoon,COALESCE(SUM(due_at<=?1),0) AS overdue
      FROM card_report_groups g WHERE closed_at IS NULL AND ${reportReviewerMayRead}`).bind(now, now + 2 * HOUR, actorId, actorId).first(),
    db.prepare(`WITH durations AS (
      SELECT closed_at-created_at AS duration, ROW_NUMBER() OVER(ORDER BY closed_at-created_at) AS pos,
        COUNT(*) OVER() AS total FROM card_report_groups g WHERE closed_at>=? AND ${reportReviewerMayRead}
      ) SELECT COALESCE(MAX(total),0) AS closed,AVG(duration) AS medianMs
      FROM durations WHERE pos IN ((total+1)/2,(total+2)/2)`).bind(now - 7 * DAY, actorId).first(),
    db.prepare(`SELECT COUNT(*) AS closedTotal FROM card_report_groups g WHERE closed_at IS NOT NULL AND ${reportReviewerMayRead}`).bind(actorId).first(),
  ]);
  return { ...open, ...recent, ...closed };
}

export async function cardReportDetail(db: D1Database, actorId: string, key: { groupId: string } | { cardId: number }, allowAdult: boolean, offset = 0, names?: ReviewerNames, env?: Env) {
  const groupId = "groupId" in key ? key.groupId : key.cardId;
  const target = "groupId" in key ? "g.id=?" : "g.card_id=? AND g.closed_at IS NULL";
  const scope = `SELECT g.id FROM card_report_groups g WHERE ${target} AND ${reportReviewerMayRead} AND ${ageGate}`;
  const visibility = [groupId, actorId, Number(allowAdult)] as const;
  // The same D1 transaction reads the role/rating fence and the selected report revision.
  const [groups, restrictions, reports, players, events, published] = await db.batch<Record<string, unknown>>([
    db.prepare(`${staffProjection(!!names)} WHERE ${target} AND ${reportReviewerMayRead}`).bind(actorId, groupId, actorId),
    db.prepare(`SELECT ${restrictedNow} AS restricted FROM card_report_groups g WHERE ${target} AND ${reportReviewerMayRead}`).bind(groupId, actorId),
    db.prepare(`SELECT id,reason,note,reporter_code AS reporterCode,source,created_at AS createdAt,due_at AS dueAt
      ${names ? `,COALESCE((SELECT v.version_id FROM hosting_versions v WHERE ${reportedVersionSql("card_reports","v")}), '') AS version` : ""}
      FROM card_reports WHERE group_id=(${scope}) ORDER BY created_at,id LIMIT ? OFFSET ?`).bind(...visibility, PAGE + 1, offset),
    db.prepare(`SELECT COUNT(DISTINCT reporter) AS n FROM card_reports WHERE group_id=(${scope})`).bind(...visibility),
    db.prepare(`SELECT action,created_at AS at ${names ? ",actor_member_id AS staffId" : ""} FROM audit_log
      WHERE subject_kind='card_report' AND subject_id=(${scope}) AND action<>'received' ORDER BY created_at LIMIT 100`).bind(...visibility),
    // Legacy only. V2 reads the selected report's sealed revision through the case route.
    ...(!names && env ? [db.prepare(`SELECT c.names,c.summaries,c.tags,c.approved_version_id,c.reviewed_hash,json_extract(v.public_role,'$.welcome') AS welcome
      FROM card_report_groups g JOIN cards c ON c.id=g.card_id
      LEFT JOIN hosting_versions v ON v.version_id=c.approved_version_id
      WHERE g.id=(${scope}) AND c.status='approved' AND c.public_blocked=0`).bind(...visibility)] : []),
  ]);
  const group = groups.results[0] as unknown as Group | undefined;
  if (!group) return null;
  if (!allowAdult && restrictions.results[0]?.restricted) throw new HttpError(403, "age_verification_required");
  // Approval can outlive a Provider privacy change. Withhold the preview on
  // version drift or unavailable policy, without hiding the original report.
  let card: Record<string, unknown> | undefined = published?.results[0];
  if (env && card) {
    try {
      const current = await getCard(db, String(group.card_id));
      if (!current || current.approved_version_id !== card.approved_version_id || current.reviewed_hash !== card.reviewed_hash
        || current.status !== "approved" || (current.rating === "R" && !allowAdult)) card = undefined;
      else {
        const access = await currentCardAccess(env, current, "detail");
        if (!access.reachable || access.access !== "public") card = undefined;
      }
    } catch { card = undefined; }
  } else card = undefined;
  return {
    content: card ? { names: nameOf(String(card.names)), summaries: nameOf(String(card.summaries)),
      tags: JSON.parse(String(card.tags)) as string[], welcome: typeof card.welcome === "string" ? card.welcome : "" } : null,
    ...groupSummary(group, actorId, undefined, allowAdult, names), actions: await reportDispositions(db, group, !!names), players: Number(players.results[0]?.n ?? 0),
    reports: reports.results.slice(0, PAGE) as unknown as ReportDetail[], hasNext: reports.results.length > PAGE,
    events: names ? events.results.map(({staffId,...event}) => ({
      ...event, actor: staffLabel(names,staffId as string | null,null),
    })) : events.results, internalNote: group.internal_note, message: group.public_message,
  };
}

export async function claimCardReports(db: D1Database, groupId: string, actorId: string, operationId: string, now: number, allowAdult: boolean, names?: ReviewerNames, revision?: number, env?: Env) {
  const auditId = crypto.randomUUID();
  const assignment = revision === undefined ? `NOT (${activeAssignment(!!names)})`
    : `g.revision=? AND g.due_at<=? AND g.assigned_to<>? AND ${activeAssignment(!!names)}`;
  const [, changed] = await db.batch([
    db.prepare(`INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,operation_id,created_at,before_json,after_json)
      SELECT ?,'card_report',g.id,?,'human',IIF(g.assigned_to IS NULL,'claimed','reclaimed'),?,?,json_object('assignedTo',g.assigned_to),json_object('assignedTo',?)
      FROM card_report_groups g WHERE g.id=? AND g.closed_at IS NULL AND ${reportReviewerMayRead} AND ${ageGate}
        ${names ? "AND "+activeAssignment(true, "?2") : ""}
        AND NOT ${previousHandler} AND ${assignment}
      ON CONFLICT(actor_member_id,operation_id) DO NOTHING`).bind(auditId, actorId, operationId, now, actorId, groupId, actorId, Number(allowAdult), actorId, ...(revision === undefined ? [] : [revision, now, actorId])),
    db.prepare(`UPDATE card_report_groups SET assigned_to=?,claimed_at=?,revision=revision+1 WHERE id=? AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`)
      .bind(actorId, now, groupId, auditId),
  ]);
  const group = await cardReportDetail(db, actorId, { groupId }, allowAdult, 0, names, env);
  if (!group) throw new HttpError(404, "card_report_not_found");
  if (!group.mine || group.closedAt || (!changed.meta.changes && !await db.prepare(
    `SELECT 1 FROM audit_log WHERE actor_member_id=? AND operation_id=? AND subject_kind='card_report'
      AND subject_id=? AND action IN ('claimed','reclaimed')`).bind(actorId,operationId,groupId).first())) {
    throw new HttpError(409, "card_report_claim_conflict");
  }
  return group;
}

async function reportDispositions(db: D1Database, group: Group, v2: boolean) {
  if (!group.assigned_to || group.claimed_at === null) return [];
  const end = group.closed_at ?? Date.now();
  const result = await db.prepare(`WITH assignments AS MATERIALIZED (
      SELECT actor_member_id AS actor,created_at AS starts,
        LEAD(created_at,1,?3) OVER (ORDER BY created_at,id) AS ends
      FROM audit_log WHERE subject_kind='card_report' AND subject_id=?2 AND action IN ('claimed','reclaimed')
    ) SELECT
    EXISTS(SELECT 1 FROM assignments a CROSS JOIN moderation_cases c WHERE c.card_number=?1 AND c.created_by=a.actor AND c.created_at BETWEEN a.starts AND a.ends
      AND (c.status='confirmed' OR (c.action='suspend' AND c.status IN ('pending','disputed')))) ${v2 ? `OR EXISTS(SELECT 1 FROM moderation_proposals p
        WHERE p.report_group_id=?2 AND p.card_id=?1 AND p.status='applied')` : ""} AS visibility,
    EXISTS(SELECT 1 FROM assignments a CROSS JOIN review_submissions s WHERE s.card_id=?1 AND s.reopened_by=a.actor
      AND s.submitted_at BETWEEN a.starts AND a.ends AND s.reopen_of IS NOT NULL) AS rereview,
    EXISTS(SELECT 1 FROM assignments a CROSS JOIN audit_log e WHERE e.subject_kind='card' AND e.subject_id=CAST(?1 AS TEXT)
      AND e.actor_member_id=a.actor AND e.created_at BETWEEN a.starts AND a.ends AND e.action='rating_correction') AS rating`)
    .bind(group.card_id, group.id, end).first<Record<string, number>>();
  return ["visibility", "rereview", "rating"].filter(action => result?.[action] === 1);
}

export async function closeCardReports(db: D1Database, input: {
  groupId: string; actorId: string; operationId: string; now: number; revision: number;
  result: "upheld" | "dismissed"; note: string; message: string; allowAdult: boolean;
}, names?: ReviewerNames) {
  const { groupId, actorId, operationId, now, revision, result, note, message, allowAdult } = input;
  const find = () => db.prepare(`SELECT * FROM card_report_groups g WHERE id=? AND ${reportReviewerMayRead}`).bind(groupId, actorId).first<Group>();
  const before = await find();
  if (!before) throw new HttpError(404, "card_report_not_found");
  if (!allowAdult && isRestricted(before, (await currentCards(db, [before.card_id])).get(before.card_id))) {
    throw new HttpError(403, "age_verification_required");
  }
  if (!before.closed_at && before.assigned_to === actorId && before.revision === revision) {
    const actions = await reportDispositions(db, before, !!names);
    const disposition = actions.length > 1 ? "multiple" : actions[0] ?? "none";
    await db.prepare(`UPDATE card_report_groups AS g SET closed_at=?,result=?,disposition=?,internal_note=?,public_message=?,operation_id=?
      WHERE id=? AND assigned_to=? AND revision=? AND closed_at IS NULL AND ${reportReviewerMayRead} AND ${ageGate}
      ${names ? "AND "+activeAssignment(true) : ""}
      AND NOT EXISTS(SELECT 1 FROM audit_log WHERE actor_member_id=? AND operation_id=?)`)
      .bind(now, result, disposition, note, message, operationId, groupId, actorId, revision, actorId, Number(allowAdult), actorId, operationId).run();
  }
  const row = await find();
  if (!row) throw new HttpError(404, "card_report_not_found");
  if (row.operation_id !== operationId || row.assigned_to !== actorId || row.revision !== revision ||
    row.result !== result || row.internal_note !== note || row.public_message !== message) {
    throw new HttpError(409, "card_report_close_conflict");
  }
  return cardReportDetail(db, actorId, { groupId }, allowAdult, 0, names);
}

export async function markCardReportsOverdue(db: D1Database, now: number) {
  await db.prepare(`UPDATE card_reports SET overdue_at=?1 WHERE id IN (
    SELECT id FROM card_reports WHERE closed_at IS NULL AND overdue_at IS NULL AND due_at<=?1 ORDER BY due_at LIMIT 100
  )`).bind(now).run();
}

export function configuredReportReasons(cover: boolean) {
  return CARD_REPORT_REASONS.filter(reason => reason !== "cover" || cover);
}

// The legacy token may be a hash or a source ID. Only a direct primary-key
// match to the approved sealed edition is evidence. Never search the draft.
export function reportedVersionSql(report: string, version: string) {
  return `${version}.version_id=substr(${report}.version,10)
    AND ${report}.version='approved:'||${version}.version_id
    AND ${version}.card_id=${report}.card_id AND ${version}.state='approved'
    AND NULLIF(${version}.hosted_revision_id,'') IS NOT NULL
    AND ((${report}.version_id IS NULL AND ${report}.hosted_revision_id IS NULL)
      OR (${report}.version_id=${version}.version_id AND ${report}.hosted_revision_id=${version}.hosted_revision_id))`;
}

// A withdrawn publication may retain only its last approved version. The
// caller must also require an approved hosting_versions row for this work.
export const currentEditionId = (card: string) =>
  `COALESCE(${card}.approved_version_id, CASE WHEN ${card}.status='unshared' THEN ${card}.last_public_version_id END)`;
export const matchesEdition = (card: string, version: string) =>
  `${version}.version_id=${currentEditionId(card)}
    AND (${version}.hosted_revision_id=${card}.approved_hosted_role_id
      OR (${card}.status='unshared' AND ${card}.approved_hosted_role_id IS NULL))`;

// SQL fragments are placeholders or column names from the proposal writer.
// The writer also fences the target version, provider policy and epoch.
export function reportProposalAllowedSql(input: {
  reportId: string; groupId: string; actorId: string; cardId: string; versionId: string;
}) {
  return `EXISTS(SELECT 1 FROM card_reports evidence
    JOIN card_report_groups g ON g.id=evidence.group_id AND g.card_id=evidence.card_id
    JOIN cards target ON target.id=g.card_id AND target.provider=g.provider AND target.source_role_id=g.source_role_id
      AND target.author_num_id=g.author_num_id
    JOIN hosting_versions edition ON ${reportedVersionSql("evidence","edition")}
      AND edition.provider=g.provider AND edition.source_role_id=g.source_role_id
    JOIN works owner ON owner.id=edition.work_id AND owner.member_id=edition.member_id
      AND owner.source_provider=g.provider AND owner.source_role_id=g.source_role_id
    JOIN members handler ON handler.id=g.assigned_to
    WHERE evidence.id=${input.reportId} AND g.id=${input.groupId} AND g.card_id=${input.cardId}
      AND edition.version_id=${input.versionId} AND ${matchesEdition("target","edition")}
      AND g.closed_at IS NULL AND evidence.closed_at IS NULL AND g.claimed_at IS NOT NULL
      AND g.assigned_to=${input.actorId} AND g.assigned_to<>owner.member_id AND ${activeAssignment(true)}
      AND ((g.restricted=0 AND edition.rating IS NOT 'R' AND target.rating IS NOT 'R')
        OR (handler.age_verified_at IS NOT NULL AND handler.country_region IS NOT 'CN')))`;
}
