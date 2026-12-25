import { auditStmt, auditStmtIfChanged } from "./audit";
import { bumpOp } from "./ops-metrics";
import { HttpError } from "./types";

/**
 * Human-reviewer moderation queue, evidence viewer, claim/takeover, closure, and room-mute service
 * (Phase 3 of 2026-12-25-mp-report-block, D-20261225-17).
 *
 * Security & privacy invariants:
 * - Strictly human reviewers only (`humanOnly` enforced at route layer; AI review agents forbidden).
 * - Account-class isolation: production human reviewers (`normal`) never see QA `test` account cases
 *   in queue/detail/claim/close (matched via target `account_class = actor.account_class`).
 * - Durable self-review & participant recusal: a reviewer who is the target, a reporter/target in the
 *   same room, in `room_report_group_participants` (durable across 24-48h recent-room expiry), or in
 *   `member_recent_rooms` gets `403 moderation_self_review` and never sees the group in queue.
 * - Restricted R-rated room cases (snapshot OR live `cards.rating = 'R'`) require
 *   `age_verified_at IS NOT NULL AND country_region IS NOT 'CN'`.
 * - Every detail read appends an `evidence_viewed` (or `appeal_evidence_viewed` when unsealing) row
 *   to `audit_log` with ZERO verbatim chat text.
 * - Claim ownership: an actively claimed group can ONLY be closed by its current assignee (another
 *   reviewer must reclaim it after `due_at` first).
 * - Closure requires non-empty structured `internalNote` (without verbatim quotes).
 *   - `dismissed`: always purges evidence immediately in the same atomic batch.
 *   - `upheld`: follows owner-configured `roomReportAppealHoldDays` in `community_settings`:
 *     - unset / 0 (Option 1): purges evidence immediately in the same batch;
 *     - > 0 (Option 2, e.g. 7 or 14 days): seals evidence until `now + holdDays * DAY`; during appeal window
 *       only `manager`/`owner` (or `communityAdmin`, checked lazily) may view sealed appeal evidence.
 * - `room_mutes` restricts ONLY new room creation, new joins, and `next()` — NEVER reconnects or single-player play.
 *   Muting an active reviewer or downgrading/clearing a permanent mute requires `manager`/`owner`/`communityAdmin`.
 * - Mutation endpoints (`claim`, `close`, `setRoomMute`, `clearRoomMute`) support idempotent `operation_id`
 *   replay (returning 200 on exact match, 409 `moderation_conflict` on payload/target mismatch).
 */

export const ROOM_REPORT_APPEAL_HOLD_DAYS_SETTING_KEY = "roomReportAppealHoldDays";
export const ROOM_DISPOSITIONS = [
  "none",
  "warn",
  "room_mute_7d",
  "room_mute_30d",
  "room_mute_perm",
  "escalate_account",
] as const;
export type RoomDisposition = (typeof ROOM_DISPOSITIONS)[number];
export type RoomReportResult = "upheld" | "dismissed";

const DAY = 86_400_000;
const PAGE_DEFAULT = 30;
const PAGE_MAX = 50;

const RESTRICTED_LIVE_SQL =
  "(g.restricted = 1 OR (g.card_id IS NOT NULL AND EXISTS (SELECT 1 FROM cards c WHERE c.id = g.card_id AND c.rating = 'R')))";

export function isRoomDisposition(v: unknown): v is RoomDisposition {
  return typeof v === "string" && (ROOM_DISPOSITIONS as readonly string[]).includes(v);
}

/** Reads optional appeal hold days for upheld cases (0 = Option 1 immediate purge; 1..90 = Option 2 appeal hold). */
export async function readAppealHoldDays(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT value FROM community_settings WHERE key = ?")
    .bind(ROOM_REPORT_APPEAL_HOLD_DAYS_SETTING_KEY)
    .first<{ value: string }>();
  if (!row) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return 0;
  }
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 0) return 0;
  return Math.min(90, parsed);
}

/**
 * Room-entry gate helper: returns `false` (not muted or expired), `null` (permanent room mute),
 * or `number` (epoch ms expiry). Per D-20261225-17 Rule 5, call ONLY on new room create / join / next,
 * NEVER on reconnect to an in-progress room or single-player card play.
 */
export async function roomMutedUntil(db: D1Database, memberId: string, now: number): Promise<number | null | false> {
  const row = await db.prepare("SELECT until FROM room_mutes WHERE member_id = ?").bind(memberId).first<{ until: number | null }>();
  if (!row) return false;
  if (row.until !== null && row.until <= now) return false;
  return row.until;
}

export async function reviewerCanReadRestricted(db: D1Database, reviewerId: string): Promise<boolean> {
  const ok = await db
    .prepare("SELECT 1 FROM members WHERE id = ? AND age_verified_at IS NOT NULL AND country_region IS NOT 'CN'")
    .bind(reviewerId)
    .first();
  return Boolean(ok);
}

export async function reviewerStaffRole(db: D1Database, reviewerId: string): Promise<"reviewer" | "manager" | "owner"> {
  const row = await db
    .prepare("SELECT role FROM reviewers WHERE member_id = ? AND revoked_at IS NULL")
    .bind(reviewerId)
    .first<{ role: "reviewer" | "manager" | "owner" }>();
  return row?.role ?? "reviewer";
}

async function resolveElevatedPrivilege(
  db: D1Database,
  actorId: string,
  checkCommunityAdmin?: () => Promise<boolean>,
): Promise<boolean> {
  const role = await reviewerStaffRole(db, actorId);
  if (role === "manager" || role === "owner") return true;
  return checkCommunityAdmin ? await checkCommunityAdmin() : false;
}

async function accountClassOf(db: D1Database, memberId: string): Promise<"normal" | "test"> {
  const row = await db.prepare("SELECT account_class FROM members WHERE id = ?").bind(memberId).first<{ account_class: string }>();
  return row?.account_class === "test" ? "test" : "normal";
}

type PriorAuditRow = {
  subject_kind: string;
  subject_id: string;
  action: string;
  reason: string | null;
  after_json: string;
};

async function findAuditByOperation(
  db: D1Database,
  actorId: string,
  operationId: string,
): Promise<PriorAuditRow | null> {
  return (await db.prepare(`
    SELECT subject_kind, subject_id, action, reason, after_json
    FROM audit_log
    WHERE actor_member_id = ? AND operation_id = ?
    LIMIT 1
  `).bind(actorId, operationId).first<PriorAuditRow>()) ?? null;
}

function parseJsonObj(raw: string | null | undefined): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

type GroupRow = {
  id: string;
  room_code: string;
  target_member_id: string;
  card_id: number | null;
  card_version: string;
  restricted: number;
  live_restricted?: number;
  room_ended_at: number | null;
  created_at: number;
  due_at: number;
  priority: number;
  count: number;
  revision: number;
  assigned_to: string | null;
  claimed_at: number | null;
  closed_at: number | null;
  result: RoomReportResult | null;
  disposition: RoomDisposition | null;
  internal_note: string | null;
  evidence_purged_at: number | null;
  target_handle?: string | null;
  target_display_name?: string | null;
  target_account_class?: string | null;
  assignee_handle?: string | null;
};

async function assertReviewerCanAccessGroup(
  db: D1Database,
  group: GroupRow,
  actorId: string,
): Promise<boolean> {
  const actorClass = await accountClassOf(db, actorId);
  const targetClass = group.target_account_class === "test"
    ? "test"
    : group.target_account_class === "normal"
      ? "normal"
      : await accountClassOf(db, group.target_member_id);
  if (actorClass !== targetClass) {
    throw new HttpError(404, "room_report_not_found");
  }
  if (group.target_member_id === actorId) {
    throw new HttpError(403, "moderation_self_review");
  }
  const [wasParticipant, wasReporterInRoom, wasTargetInRoom, wasRecentInRoom, cardRating] = await Promise.all([
    db.prepare("SELECT 1 FROM room_report_group_participants WHERE group_id = ? AND member_id = ?")
      .bind(group.id, actorId).first(),
    db.prepare("SELECT 1 FROM room_reports WHERE room_code = ? AND reporter_member_id = ? LIMIT 1")
      .bind(group.room_code, actorId).first(),
    db.prepare("SELECT 1 FROM room_reports WHERE room_code = ? AND target_member_id = ? LIMIT 1")
      .bind(group.room_code, actorId).first(),
    db.prepare("SELECT 1 FROM member_recent_rooms WHERE member_id = ? AND room_code = ?")
      .bind(actorId, group.room_code).first(),
    group.restricted === 1 || group.card_id === null
      ? Promise.resolve(null)
      : db.prepare("SELECT rating FROM cards WHERE id = ?").bind(group.card_id).first<{ rating: string | null }>(),
  ]);
  if (wasParticipant || wasReporterInRoom || wasTargetInRoom || wasRecentInRoom) {
    throw new HttpError(403, "moderation_self_review");
  }
  const isRestricted = group.restricted === 1 || group.live_restricted === 1 || cardRating?.rating === "R";
  if (isRestricted && !(await reviewerCanReadRestricted(db, actorId))) {
    throw new HttpError(403, "age_verification_required");
  }
  return isRestricted;
}

export async function listRoomReportQueue(
  db: D1Database,
  actorId: string,
  opts: { tab: "open" | "closed"; priority?: "all" | "urgent"; offset?: number; limit?: number; now: number },
) {
  const [allowRestricted, actorClass] = await Promise.all([
    reviewerCanReadRestricted(db, actorId),
    accountClassOf(db, actorId),
  ]);
  const offset = Math.max(0, Math.min(30_000, Math.floor(opts.offset ?? 0)));
  const pageSize = Math.max(1, Math.min(PAGE_MAX, Math.floor(opts.limit ?? PAGE_DEFAULT)));

  const recusalSql = `
    g.target_member_id <> ?1
    AND tm.account_class = ?5
    AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?1)
    AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?1)
    AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?1)
    AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?1 AND mr.room_code = g.room_code)
    AND (?2 = 1 OR NOT ${RESTRICTED_LIVE_SQL})
  `;
  const urgentSql = opts.priority === "urgent" ? "AND g.priority >= 1" : "";
  const whereSql = opts.tab === "open"
    ? `g.closed_at IS NULL AND ${recusalSql} ${urgentSql}`
    : `g.closed_at IS NOT NULL AND ${recusalSql} ${urgentSql}`;
  const orderSql = opts.tab === "open"
    ? "ORDER BY g.priority DESC, g.due_at ASC, g.created_at ASC"
    : "ORDER BY g.closed_at DESC, g.id ASC";

  const { results } = await db.prepare(`
    SELECT g.*,
           CASE WHEN ${RESTRICTED_LIVE_SQL} THEN 1 ELSE 0 END AS live_restricted,
           tm.handle AS target_handle,
           COALESCE(NULLIF(tm.display_name, ''), tm.handle) AS target_display_name,
           am.handle AS assignee_handle
    FROM room_report_groups g
    JOIN members tm ON tm.id = g.target_member_id
    LEFT JOIN members am ON am.id = g.assigned_to
    WHERE ${whereSql}
    ${orderSql}
    LIMIT ?3 OFFSET ?4
  `).bind(actorId, allowRestricted ? 1 : 0, pageSize + 1, offset, actorClass).all<GroupRow>();

  const hasNext = results.length > pageSize;
  const items = results.slice(0, pageSize).map((g) => ({
    id: g.id,
    cardId: g.card_id,
    cardVersion: g.card_version,
    restricted: g.restricted === 1 || g.live_restricted === 1,
    targetHandle: g.target_handle ?? null,
    targetDisplayName: g.target_display_name ?? null,
    count: g.count,
    priority: g.priority,
    revision: g.revision,
    createdAt: g.created_at,
    dueAt: g.due_at,
    overdue: g.closed_at === null && g.due_at <= opts.now,
    assignedTo: g.assignee_handle ?? null,
    mine: g.assigned_to === actorId,
    canTakeOver: g.closed_at === null && g.assigned_to !== null && g.assigned_to !== actorId && g.due_at <= opts.now,
    closedAt: g.closed_at,
    result: g.result,
    disposition: g.disposition,
    evidencePurged: g.evidence_purged_at !== null,
  }));

  return { items, hasNext };
}

export async function getRoomReportDetail(
  db: D1Database,
  input: {
    groupId: string;
    actorId: string;
    isAppealAdmin?: boolean;
    checkCommunityAdmin?: () => Promise<boolean>;
    now: number;
  },
) {
  const g = await db.prepare(`
    SELECT g.*,
           CASE WHEN ${RESTRICTED_LIVE_SQL} THEN 1 ELSE 0 END AS live_restricted,
           tm.handle AS target_handle,
           COALESCE(NULLIF(tm.display_name, ''), tm.handle) AS target_display_name,
           tm.account_class AS target_account_class,
           am.handle AS assignee_handle
    FROM room_report_groups g
    LEFT JOIN members tm ON tm.id = g.target_member_id
    LEFT JOIN members am ON am.id = g.assigned_to
    WHERE g.id = ?
  `).bind(input.groupId).first<GroupRow>();
  if (!g) throw new HttpError(404, "room_report_not_found");

  const isRestricted = await assertReviewerCanAccessGroup(db, g, input.actorId);

  const [reportsRes, evidenceRes, activeMute] = await Promise.all([
    db.prepare(`
      SELECT id, reporter_code, reason, note, anchor_seq, abusive_flag, created_at, closed_at
      FROM room_reports
      WHERE group_id = ?
      ORDER BY created_at ASC, id ASC
    `).bind(g.id).all<{
      id: string;
      reporter_code: string;
      reason: string;
      note: string;
      anchor_seq: number | null;
      abusive_flag: number;
      created_at: number;
      closed_at: number | null;
    }>(),
    db.prepare(`
      SELECT report_id, messages_json, created_at, expires_at, purged_at
      FROM room_report_evidence
      WHERE group_id = ?
      ORDER BY created_at ASC, report_id ASC
    `).bind(g.id).all<{
      report_id: string;
      messages_json: string | null;
      created_at: number;
      expires_at: number;
      purged_at: number | null;
    }>(),
    roomMutedUntil(db, g.target_member_id, input.now),
  ]);

  const evidenceByReport = new Map(evidenceRes.results.map((e) => [e.report_id, e]));
  let hasUnpurgedEvidence = false;
  for (const r of reportsRes.results) {
    const ev = evidenceByReport.get(r.id);
    if (ev && ev.purged_at === null && ev.messages_json !== null) {
      hasUnpurgedEvidence = true;
      break;
    }
  }

  // Only check elevated appeal-unseal privilege lazily when the case actually has sealed unpurged appeal evidence!
  const sealedForAppeal =
    g.closed_at !== null &&
    g.result === "upheld" &&
    g.evidence_purged_at === null &&
    hasUnpurgedEvidence;
  let mayReadEvidence = true;
  if (sealedForAppeal) {
    mayReadEvidence = input.isAppealAdmin !== undefined
      ? input.isAppealAdmin
      : await resolveElevatedPrivilege(db, input.actorId, input.checkCommunityAdmin);
  }

  const reports = reportsRes.results.map((r) => {
    const ev = evidenceByReport.get(r.id);
    const purged = !ev || ev.purged_at !== null || ev.messages_json === null;
    let parsedEvidence: unknown = null;
    if (!purged && mayReadEvidence && ev?.messages_json) {
      try { parsedEvidence = JSON.parse(ev.messages_json); } catch { parsedEvidence = null; }
    }
    return {
      id: r.id,
      reporterCode: r.reporter_code,
      reason: r.reason,
      note: r.note,
      anchorSeq: r.anchor_seq,
      abusiveFlag: r.abusive_flag === 1,
      createdAt: r.created_at,
      evidencePurged: purged,
      sealedForAppeal: !purged && !mayReadEvidence,
      evidence: parsedEvidence,
    };
  });

  // Mandatory audit trail on EVERY detail/evidence read (never logs verbatim chat text!).
  await db.batch([
    auditStmt(db, {
      subjectKind: "room_report",
      subjectId: g.id,
      actorMemberId: input.actorId,
      actorKind: "human",
      action: sealedForAppeal && mayReadEvidence && hasUnpurgedEvidence ? "appeal_evidence_viewed" : "evidence_viewed",
      after: { reportCount: reports.length, hasUnpurgedEvidence, unsealed: mayReadEvidence && hasUnpurgedEvidence },
      operationId: crypto.randomUUID(),
      now: input.now,
    }),
  ]);

  return {
    id: g.id,
    cardId: g.card_id,
    cardVersion: g.card_version,
    restricted: isRestricted,
    roomEndedAt: g.room_ended_at,
    targetHandle: g.target_handle ?? null,
    targetDisplayName: g.target_display_name ?? null,
    targetRoomMuteUntil: activeMute === false ? undefined : activeMute,
    count: g.count,
    priority: g.priority,
    revision: g.revision,
    createdAt: g.created_at,
    dueAt: g.due_at,
    assignedTo: g.assignee_handle ?? null,
    mine: g.assigned_to === input.actorId,
    closedAt: g.closed_at,
    result: g.result,
    disposition: g.disposition,
    internalNote: g.internal_note,
    evidencePurged: g.evidence_purged_at !== null || !hasUnpurgedEvidence,
    reports,
  };
}

export async function claimRoomReportGroup(
  db: D1Database,
  input: { groupId: string; actorId: string; revision: number; operationId: string; now: number },
) {
  const g = await db.prepare(`
    SELECT g.*, tm.account_class AS target_account_class
    FROM room_report_groups g
    LEFT JOIN members tm ON tm.id = g.target_member_id
    WHERE g.id = ?
  `).bind(input.groupId).first<GroupRow>();
  if (!g) throw new HttpError(404, "room_report_not_found");
  await assertReviewerCanAccessGroup(db, g, input.actorId);

  const prior = await findAuditByOperation(db, input.actorId, input.operationId);
  if (prior) {
    if (prior.subject_kind === "room_report" && prior.subject_id === g.id && (prior.action === "claimed" || prior.action === "reclaimed")) {
      return { id: g.id, revision: g.revision, claimed: true, replay: true };
    }
    throw new HttpError(409, "moderation_conflict");
  }

  if (g.closed_at !== null) throw new HttpError(409, "moderation_conflict");
  if (g.revision !== input.revision) throw new HttpError(409, "moderation_conflict");

  const isTakeover = g.assigned_to !== null && g.assigned_to !== input.actorId;
  if (isTakeover && g.due_at > input.now) {
    throw new HttpError(409, "moderation_conflict");
  }
  if (g.assigned_to === input.actorId) {
    return { id: g.id, revision: g.revision, claimed: true };
  }

  let results: D1Result[];
  try {
    results = await db.batch([
      db.prepare(`
        UPDATE room_report_groups
        SET assigned_to = ?1, claimed_at = ?2, revision = revision + 1
        WHERE id = ?3 AND closed_at IS NULL AND revision = ?4
          AND (assigned_to IS NULL OR (assigned_to <> ?1 AND due_at <= ?2))
      `).bind(input.actorId, input.now, g.id, input.revision),
      auditStmtIfChanged(db, {
        subjectKind: "room_report",
        subjectId: g.id,
        actorMemberId: input.actorId,
        actorKind: "human",
        action: isTakeover ? "reclaimed" : "claimed",
        before: { assignedTo: g.assigned_to, revision: g.revision },
        after: { assignedTo: input.actorId, revision: g.revision + 1 },
        operationId: input.operationId,
        now: input.now,
      }),
    ]);
  } catch (err) {
    if (/UNIQUE constraint/.test(String(err))) {
      const raced = await findAuditByOperation(db, input.actorId, input.operationId);
      if (raced && raced.subject_kind === "room_report" && raced.subject_id === g.id && (raced.action === "claimed" || raced.action === "reclaimed")) {
        const cur = await db.prepare("SELECT revision FROM room_report_groups WHERE id = ?").bind(g.id).first<{ revision: number }>();
        return { id: g.id, revision: cur?.revision ?? g.revision, claimed: true, replay: true };
      }
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }

  if (!results[0]?.meta.changes) throw new HttpError(409, "moderation_conflict");
  return { id: g.id, revision: g.revision + 1, claimed: true };
}

export async function closeRoomReportGroup(
  db: D1Database,
  input: {
    groupId: string;
    actorId: string;
    result: RoomReportResult;
    disposition: RoomDisposition;
    internalNote: string;
    abusiveReportIds?: string[];
    revision: number;
    operationId: string;
    now: number;
  },
) {
  if (input.result === "dismissed" && input.disposition !== "none") {
    throw new HttpError(400, "invalid_arguments");
  }
  const rawAbusive = input.abusiveReportIds ?? [];
  if (rawAbusive.some((id) => typeof id !== "string" || id.trim().length === 0)) {
    throw new HttpError(400, "invalid_arguments");
  }
  const abusiveIds = Array.from(new Set(rawAbusive.map((id) => id.trim()))).sort();
  if (abusiveIds.length > 0 && input.result !== "dismissed") {
    throw new HttpError(400, "invalid_arguments");
  }
  if (abusiveIds.length > 50) throw new HttpError(400, "invalid_arguments");

  const g = await db.prepare(`
    SELECT g.*, tm.account_class AS target_account_class
    FROM room_report_groups g
    LEFT JOIN members tm ON tm.id = g.target_member_id
    WHERE g.id = ?
  `).bind(input.groupId).first<GroupRow>();
  if (!g) throw new HttpError(404, "room_report_not_found");
  await assertReviewerCanAccessGroup(db, g, input.actorId);

  const checkCloseReplay = (prior: PriorAuditRow | null) => {
    if (!prior) return null;
    if (prior.subject_kind !== "room_report" || prior.subject_id !== g.id || prior.action !== "closed") {
      throw new HttpError(409, "moderation_conflict");
    }
    const after = parseJsonObj(prior.after_json);
    const prevAbusive = Array.isArray(after.abusiveReportIds) ? after.abusiveReportIds : [];
    if (
      after.result !== input.result ||
      after.disposition !== input.disposition ||
      (prior.reason ?? "") !== input.internalNote ||
      JSON.stringify(prevAbusive) !== JSON.stringify(abusiveIds)
    ) {
      throw new HttpError(409, "moderation_conflict");
    }
    return {
      id: g.id,
      result: input.result,
      disposition: input.disposition,
      evidencePurged: Boolean(after.evidencePurged),
      appealHoldDays: typeof after.appealHoldDays === "number" ? after.appealHoldDays : 0,
      revision: g.revision,
      replay: true,
    };
  };

  const replayed = checkCloseReplay(await findAuditByOperation(db, input.actorId, input.operationId));
  if (replayed) return replayed;

  if (g.closed_at !== null || g.revision !== input.revision) {
    throw new HttpError(409, "moderation_conflict");
  }
  // Claimed groups may ONLY be closed by their current assignee (others must reclaim after due_at first).
  if (g.assigned_to !== null && g.assigned_to !== input.actorId) {
    throw new HttpError(409, "moderation_conflict");
  }

  // Validate every supplied abusiveReportId belongs to this group.
  if (abusiveIds.length > 0) {
    const found = await db.prepare(`
      SELECT COUNT(*) AS n FROM room_reports
      WHERE group_id = ?1 AND id IN (SELECT value FROM json_each(?2))
    `).bind(g.id, JSON.stringify(abusiveIds)).first<{ n: number }>();
    if ((found?.n ?? 0) !== abusiveIds.length) {
      throw new HttpError(400, "invalid_arguments");
    }
  }

  const appealHoldDays = input.result === "upheld" ? await readAppealHoldDays(db) : 0;
  const purgeNow = input.result === "dismissed" || appealHoldDays === 0;
  const appealExpiresAt = purgeNow ? input.now : input.now + appealHoldDays * DAY;
  const auditId = crypto.randomUUID();
  const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";

  const writes: D1PreparedStatement[] = [
    db.prepare(`
      UPDATE room_report_groups
      SET assigned_to = COALESCE(assigned_to, ?1),
          claimed_at = COALESCE(claimed_at, ?2),
          closed_at = ?2,
          result = ?3,
          disposition = ?4,
          internal_note = ?5,
          operation_id = ?6,
          evidence_purged_at = ?7,
          revision = revision + 1
      WHERE id = ?8 AND closed_at IS NULL AND revision = ?9
        AND (assigned_to IS NULL OR assigned_to = ?1)
    `).bind(
      input.actorId,
      input.now,
      input.result,
      input.disposition,
      input.internalNote,
      input.operationId,
      purgeNow ? input.now : null,
      g.id,
      input.revision,
    ),
    auditStmtIfChanged(db, {
      id: auditId,
      subjectKind: "room_report",
      subjectId: g.id,
      actorMemberId: input.actorId,
      actorKind: "human",
      action: "closed",
      reason: input.internalNote,
      before: { closedAt: null, revision: g.revision },
      after: {
        result: input.result,
        disposition: input.disposition,
        evidencePurged: purgeNow,
        appealHoldDays,
        ...(abusiveIds.length > 0 ? { abusiveReportIds: abusiveIds } : {}),
      },
      operationId: input.operationId,
      now: input.now,
    }),
    db.prepare(`
      UPDATE room_reports SET closed_at = ?1
      WHERE group_id = ?2 AND closed_at IS NULL AND ${MINE}
    `).bind(input.now, g.id, auditId),
  ];

  if (purgeNow) {
    writes.push(
      db.prepare(`
        UPDATE room_report_evidence
        SET messages_json = NULL, purged_at = ?1
        WHERE group_id = ?2 AND purged_at IS NULL AND ${MINE}
      `).bind(input.now, g.id, auditId),
    );
  } else {
    writes.push(
      db.prepare(`
        UPDATE room_report_evidence
        SET expires_at = ?1
        WHERE group_id = ?2 AND purged_at IS NULL AND ${MINE}
      `).bind(appealExpiresAt, g.id, auditId),
    );
  }

  // Flag dismissed abusive reports (feeds low-trust priority tier on future urgent submissions).
  if (abusiveIds.length > 0) {
    writes.push(
      db.prepare(`
        UPDATE room_reports SET abusive_flag = 1
        WHERE group_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND ${MINE}
      `).bind(g.id, JSON.stringify(abusiveIds), auditId),
    );
  }

  // Apply room_mute sanction atomically when disposition is room_mute_*; never downgrade an existing longer/permanent mute
  // or overwrite its reason/actor when the existing mute stays longer.
  if (input.disposition === "room_mute_7d" || input.disposition === "room_mute_30d" || input.disposition === "room_mute_perm") {
    const until = input.disposition === "room_mute_7d"
      ? input.now + 7 * DAY
      : input.disposition === "room_mute_30d"
        ? input.now + 30 * DAY
        : null;
    const takesOver = "(room_mutes.until IS NOT NULL AND (excluded.until IS NULL OR excluded.until >= room_mutes.until))";
    writes.push(
      db.prepare(`
        INSERT INTO room_mutes (member_id, until, reason, by_member_id, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${MINE}
        ON CONFLICT(member_id) DO UPDATE SET
          until = CASE WHEN ${takesOver} THEN excluded.until ELSE room_mutes.until END,
          reason = CASE WHEN ${takesOver} THEN excluded.reason ELSE room_mutes.reason END,
          by_member_id = CASE WHEN ${takesOver} THEN excluded.by_member_id ELSE room_mutes.by_member_id END,
          created_at = CASE WHEN ${takesOver} THEN excluded.created_at ELSE room_mutes.created_at END
      `).bind(g.target_member_id, until, input.internalNote.slice(0, 500), input.actorId, input.now, auditId),
    );
  }

  // Notify normal-account reporters of case closure (result only, never target details or evidence).
  writes.push(
    db.prepare(`
      INSERT OR IGNORE INTO community_notifications(event_key, member_id, kind, path, created_at, extra, delivered)
      SELECT 'room-report:' || ?1 || ':' || r.reporter_member_id, r.reporter_member_id,
             'room_report_result', '/mine/reports', ?2, json_object('result', ?3), 1
      FROM room_reports r
      JOIN members m ON m.id = r.reporter_member_id AND m.account_class = 'normal'
      WHERE r.group_id = ?1 AND r.reporter_member_id IS NOT NULL AND ${MINE}
      GROUP BY r.reporter_member_id
    `).bind(g.id, input.now, input.result, auditId),
  );

  let results: D1Result[];
  try {
    results = await db.batch(writes);
  } catch (err) {
    if (/UNIQUE constraint/.test(String(err))) {
      const raced = checkCloseReplay(await findAuditByOperation(db, input.actorId, input.operationId));
      if (raced) return raced;
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }

  if (!results[0]?.meta.changes) {
    const raced = checkCloseReplay(await findAuditByOperation(db, input.actorId, input.operationId));
    if (raced) return raced;
    throw new HttpError(409, "moderation_conflict");
  }
  return {
    id: g.id,
    result: input.result,
    disposition: input.disposition,
    evidencePurged: purgeNow,
    appealHoldDays,
    revision: g.revision + 1,
  };
}

export async function setRoomMute(
  db: D1Database,
  input: {
    memberId: string;
    days: 7 | 30 | null;
    reason: string;
    actorId: string;
    operationId: string;
    checkCommunityAdmin?: () => Promise<boolean>;
    now: number;
  },
) {
  if (input.memberId === input.actorId) throw new HttpError(403, "moderation_self_review");

  const prior = await findAuditByOperation(db, input.actorId, input.operationId);
  if (prior) {
    const after = parseJsonObj(prior.after_json);
    if (
      prior.subject_kind === "room_mute" &&
      prior.subject_id === input.memberId &&
      prior.action === "mute" &&
      (prior.reason ?? "") === input.reason &&
      after.days === input.days
    ) {
      return { muted: true, until: (after.until as number | null | undefined) ?? null, replay: true };
    }
    throw new HttpError(409, "moderation_conflict");
  }

  const [before, targetIsStaff] = await Promise.all([
    db.prepare("SELECT until, reason FROM room_mutes WHERE member_id = ?")
      .bind(input.memberId).first<{ until: number | null; reason: string }>(),
    db.prepare("SELECT 1 FROM reviewers WHERE member_id = ? AND revoked_at IS NULL")
      .bind(input.memberId).first(),
  ]);

  const until = input.days === null ? null : input.now + input.days * DAY;
  const isDowngrade =
    before !== null &&
    (
      (before.until === null && until !== null) ||
      (before.until !== null && before.until > input.now && until !== null && until < before.until)
    );
  if (targetIsStaff || isDowngrade) {
    const elevated = await resolveElevatedPrivilege(db, input.actorId, input.checkCommunityAdmin);
    if (!elevated) throw new HttpError(403, "moderation_forbidden");
  }

  try {
    await db.batch([
      db.prepare(`
        INSERT INTO room_mutes (member_id, until, reason, by_member_id, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT(member_id) DO UPDATE SET
          until = excluded.until,
          reason = excluded.reason,
          by_member_id = excluded.by_member_id,
          created_at = excluded.created_at
      `).bind(input.memberId, until, input.reason.slice(0, 500), input.actorId, input.now),
      auditStmt(db, {
        subjectKind: "room_mute",
        subjectId: input.memberId,
        actorMemberId: input.actorId,
        actorKind: "human",
        action: "mute",
        reason: input.reason,
        before: before ?? {},
        after: { until, days: input.days },
        operationId: input.operationId,
        now: input.now,
      }),
    ]);
  } catch (err) {
    if (/UNIQUE constraint/.test(String(err))) {
      const raced = await findAuditByOperation(db, input.actorId, input.operationId);
      if (raced && raced.subject_kind === "room_mute" && raced.subject_id === input.memberId && raced.action === "mute") {
        const after = parseJsonObj(raced.after_json);
        if ((raced.reason ?? "") === input.reason && after.days === input.days) {
          return { muted: true, until: (after.until as number | null | undefined) ?? null, replay: true };
        }
      }
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }
  await bumpOp(db, "room_moderation", "mute", "success").catch(() => undefined);
  return { muted: true, until };
}

export async function clearRoomMute(
  db: D1Database,
  input: {
    memberId: string;
    reason: string;
    actorId: string;
    operationId: string;
    checkCommunityAdmin?: () => Promise<boolean>;
    now: number;
  },
) {
  if (input.memberId === input.actorId) throw new HttpError(403, "moderation_self_review");

  const prior = await findAuditByOperation(db, input.actorId, input.operationId);
  if (prior) {
    if (
      prior.subject_kind === "room_mute" &&
      prior.subject_id === input.memberId &&
      prior.action === "unmute" &&
      (prior.reason ?? "") === input.reason
    ) {
      await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
      return { muted: false, replay: true };
    }
    throw new HttpError(409, "moderation_conflict");
  }

  const before = await db.prepare("SELECT until, reason FROM room_mutes WHERE member_id = ?")
    .bind(input.memberId).first<{ until: number | null; reason: string }>();
  if (!before) {
    await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
    return { muted: false };
  }

  // Clearing a permanent mute requires manager / owner / communityAdmin.
  if (before.until === null) {
    const elevated = await resolveElevatedPrivilege(db, input.actorId, input.checkCommunityAdmin);
    if (!elevated) throw new HttpError(403, "moderation_forbidden");
  }

  try {
    await db.batch([
      db.prepare("DELETE FROM room_mutes WHERE member_id = ?").bind(input.memberId),
      auditStmtIfChanged(db, {
        subjectKind: "room_mute",
        subjectId: input.memberId,
        actorMemberId: input.actorId,
        actorKind: "human",
        action: "unmute",
        reason: input.reason,
        before,
        after: { muted: false },
        operationId: input.operationId,
        now: input.now,
      }),
    ]);
  } catch (err) {
    if (/UNIQUE constraint/.test(String(err))) {
      const raced = await findAuditByOperation(db, input.actorId, input.operationId);
      if (raced && raced.subject_kind === "room_mute" && raced.subject_id === input.memberId && raced.action === "unmute" && (raced.reason ?? "") === input.reason) {
        await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
        return { muted: false, replay: true };
      }
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }
  await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
  return { muted: false };
}
