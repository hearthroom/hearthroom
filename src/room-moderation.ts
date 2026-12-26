import { auditStmtIfChanged } from "./audit";
import { bumpOp } from "./ops-metrics";
import { isUuid, normalizeGroupUuid, normalizeRoomReportShortCode } from "./room-report-code";
import { HttpError } from "./types";

/**
 * Human-reviewer moderation queue, evidence viewer, claim/takeover, closure, and room-mute service
 * (Phase 3 of 2026-12-25-mp-report-block, D-20261225-17).
 *
 * Security & privacy invariants:
 * - Strictly human reviewers only (`humanOnly` enforced at route layer; AI review agents forbidden).
 * - Account-class isolation: uses `g.target_account_class` with `LEFT JOIN members` so deleted targets stay
 *   reviewable. Only listed normal reviewers can also handle test cases. Test reviewers stay test-only.
 * - Anti-oracle recusal: a reviewer who is the target, in `room_report_group_participants`,
 *   reporter/target in the same `room_code`, or in `member_recent_rooms` receives `404 room_report_not_found`
 *   (identical to a nonexistent group ID) and never sees the group in queue.
 * - Unified protection on direct mute/unmute AND case closure:
 *   - Direct `setRoomMute` / `clearRoomMute` are manager/owner/communityAdmin ONLY, AND enforce
 *     recusal against any open room report involving the target.
 *   - Placing any room-mute sanction via `closeRoomReportGroup` on an active reviewer also requires
 *     manager/owner/communityAdmin.
 *   - `setRoomMute` and `clearRoomMute` use compare-and-swap on `(until, created_at)` so concurrent
 *     upgrades (e.g. 1h -> 7d) can never be clobbered by a stale unmute.
 * - Restricted R-rated room cases (snapshot OR live `cards.rating = 'R'`) require
 *   `age_verified_at IS NOT NULL AND country_region IS NOT 'CN'`.
 * - Every detail read appends an `evidence_viewed` row to `audit_log` (ZERO verbatim chat text)
 *   and paginates `reports` (default 20, max 50).
 * - Closure (Option 1, locked by owner 2026-12-25): requires non-empty structured `internalNote`
 *   (reviewer UI reminds not to paste verbatim quotes), immediately clears BOTH
 *   `room_report_evidence.messages_json` AND `room_reports.note` in the same atomic transaction,
 *   and writes ONLY structured code (`result:disposition`) to `audit_log.reason`.
 * - Room-mute durations are fixed 5 ascending tiers (owner 2026-12-25): `1h`, `6h`, `1d`, `3d`, `7d`
 *   (no 30d or permanent; severe violations go to existing account sanctions). Every mute records a row
 *   in `room_mute_history` so reviewers see prior sanction count and last duration.
 */

export const ROOM_MUTE_DURATIONS = ["1h", "6h", "1d", "3d", "7d"] as const;
export type RoomMuteDuration = (typeof ROOM_MUTE_DURATIONS)[number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const ROOM_MUTE_DURATION_MS: Record<RoomMuteDuration, number> = {
  "1h": 1 * HOUR,
  "6h": 6 * HOUR,
  "1d": 1 * DAY,
  "3d": 3 * DAY,
  "7d": 7 * DAY,
};

export const ROOM_DISPOSITIONS = [
  "none",
  "room_mute_1h",
  "room_mute_6h",
  "room_mute_1d",
  "room_mute_3d",
  "room_mute_7d",
] as const;
export type RoomDisposition = (typeof ROOM_DISPOSITIONS)[number];
export type RoomReportResult = "upheld" | "dismissed";

const PAGE_DEFAULT = 30;
const PAGE_MAX = 50;
const DETAIL_REPORTS_DEFAULT = 20;
const DETAIL_REPORTS_MAX = 50;

const RESTRICTED_LIVE_SQL =
  "(g.restricted = 1 OR (g.card_id IS NOT NULL AND EXISTS (SELECT 1 FROM cards c WHERE c.id = g.card_id AND c.rating = 'R')))";

const ROOM_REPORT_SCOPE_SQL = `
  g.target_member_id <> ?1
  AND (g.target_account_class = ?3 OR ?3 = 'both')
  AND NOT EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?1 AND mr.room_code = g.room_code)
`;
const ROOM_REPORT_VISIBILITY_SQL = `${ROOM_REPORT_SCOPE_SQL} AND (?2 = 1 OR NOT ${RESTRICTED_LIVE_SQL})`;

export function isRoomMuteDuration(v: unknown): v is RoomMuteDuration {
  return typeof v === "string" && (ROOM_MUTE_DURATIONS as readonly string[]).includes(v);
}

export function isRoomDisposition(v: unknown): v is RoomDisposition {
  return typeof v === "string" && (ROOM_DISPOSITIONS as readonly string[]).includes(v);
}

function dispositionMuteDuration(disposition: RoomDisposition): RoomMuteDuration | null {
  if (disposition === "none") return null;
  const suffix = disposition.slice("room_mute_".length);
  return isRoomMuteDuration(suffix) ? suffix : null;
}

export interface ActiveRoomMute {
  muted: true;
  duration: RoomMuteDuration;
  until: number;
}

/**
 * Room-entry gate helper: returns `{ muted: true, duration, until }` when the member has an active
 * room mute, or `{ muted: false }` when not muted or expired. Per D-20261225-17 Rule 5, call ONLY on
 * new room create / join / next (NEVER on reconnect to an in-progress room or single-player card play),
 * and surface `until` so the muted player sees when their restriction ends.
 */
export async function readActiveRoomMute(
  db: D1Database,
  memberId: string,
  now: number,
): Promise<ActiveRoomMute | { muted: false }> {
  const row = await db
    .prepare("SELECT duration, until FROM room_mutes WHERE member_id = ?")
    .bind(memberId)
    .first<{ duration: RoomMuteDuration; until: number }>();
  if (!row || row.until <= now) return { muted: false };
  return { muted: true, duration: row.duration, until: row.until };
}

/** Convenience wrapper returning active mute expiry epoch ms or `false`. */
export async function roomMutedUntil(db: D1Database, memberId: string, now: number): Promise<number | false> {
  const active = await readActiveRoomMute(db, memberId, now);
  return active.muted ? active.until : false;
}

export interface TargetMuteHistorySummary {
  count: number;
  lastDuration: RoomMuteDuration | null;
  lastAt: number | null;
  lastUntil: number | null;
}

export async function readTargetMuteHistory(
  db: D1Database,
  memberId: string,
): Promise<TargetMuteHistorySummary> {
  const [countRow, latestRow] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM room_mute_history WHERE member_id = ? AND cleared_at IS NULL")
      .bind(memberId)
      .first<{ n: number }>(),
    db.prepare("SELECT duration, created_at, until FROM room_mute_history WHERE member_id = ? AND cleared_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1")
      .bind(memberId)
      .first<{ duration: RoomMuteDuration; created_at: number; until: number }>(),
  ]);
  return {
    count: countRow?.n ?? 0,
    lastDuration: latestRow?.duration ?? null,
    lastAt: latestRow?.created_at ?? null,
    lastUntil: latestRow?.until ?? null,
  };
}

async function restrictedReason(db: D1Database, reviewerId: string): Promise<"region" | "age" | null> {
  const state = await db.prepare(`
    SELECT country_region IS 'CN' AS region, age_verified_at IS NOT NULL AS verified
    FROM members WHERE id = ?
  `).bind(reviewerId).first<{ region: number; verified: number }>();
  if (state?.region) return "region";
  return state?.verified ? null : "age";
}

export async function reviewerCanReadRestricted(db: D1Database, reviewerId: string): Promise<boolean> {
  return (await restrictedReason(db, reviewerId)) === null;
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

// Resolve once per request from the primary, independently of the rooms gate and its cache.
// Repeat the same check in the mutation itself in case preview access was just revoked.
type ReviewScope = "normal" | "test" | "both";
const scopeSql = (actor: string) => `SELECT CASE
  WHEN account_class = 'test' THEN 'test'
  WHEN EXISTS (SELECT 1 FROM test_group_members WHERE group_id = 'rooms-preview' AND member_id = ${actor}) THEN 'both'
  ELSE 'normal' END AS scope FROM members WHERE id = ${actor}`;

async function reviewScope(db: D1Database, actorId: string): Promise<ReviewScope> {
  const scope = await db.prepare(scopeSql("?1")).bind(actorId).first<ReviewScope>("scope");
  if (!scope) throw new HttpError(403, "moderation_forbidden");
  return scope;
}

const groupAllowed = `(${scopeSql("?1")}) IN (target_account_class, 'both')`;
const targetAllowed = (actor: string, target: string) =>
  `EXISTS (SELECT 1 FROM members WHERE id = ${target} AND (${scopeSql(actor)}) IN (account_class, 'both'))`;

async function assertMuteTarget(db: D1Database, actorId: string, targetId: string) {
  const found = await db.prepare(`SELECT 1 WHERE ${targetAllowed("?1", "?2")}`).bind(actorId, targetId).first();
  if (!found) throw new HttpError(404, "community_member_missing");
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
  short_code: string | null;
  room_code: string;
  target_member_id: string;
  target_account_class: "normal" | "test";
  card_id: number | null;
  card_name?: string;
  card_names?: string | null;
  card_version: string;
  restricted: number;
  live_restricted?: number;
  room_ended_at: number | null;
  created_at: number;
  due_at: number;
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
  assignee_handle?: string | null;
};

/**
 * Checks reviewer access to a group.
 * Recused reviewers (target, room participant, same-room reporter/target, recent room) AND
 * cross-account-class callers receive `404 room_report_not_found` (zero existence oracle!).
 */
async function assertReviewerCanAccessGroup(
  db: D1Database,
  group: GroupRow,
  actorId: string,
): Promise<boolean> {
  const scope = await reviewScope(db, actorId);
  const targetClass = group.target_account_class === "test" ? "test" : "normal";
  if (scope !== "both" && scope !== targetClass) {
    throw new HttpError(404, "room_report_not_found");
  }
  if (group.target_member_id === actorId) {
    throw new HttpError(404, "room_report_not_found");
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
    throw new HttpError(404, "room_report_not_found");
  }
  const isRestricted = group.restricted === 1 || group.live_restricted === 1 || cardRating?.rating === "R";
  if (isRestricted) {
    const reason = await restrictedReason(db, actorId);
    if (reason) throw new HttpError(403, "age_verification_required", undefined, { reason });
  }
  return isRestricted;
}

/**
 * Unified recusal check for direct room-mute/unmute: forbids acting on self, any target with an
 * open OR closed room report where the actor was involved (participant/reporter/target/same room),
 * any member who reported the actor, or any member who shared a recent room with the actor.
 */
async function assertNotRecusedForMember(db: D1Database, actorId: string, targetMemberId: string): Promise<void> {
  if (actorId === targetMemberId) throw new HttpError(403, "moderation_self_review");
  const [groupConflict, reverseConflict, sharedRoom] = await Promise.all([
    db.prepare(`
      SELECT 1 FROM room_report_groups g
      WHERE g.target_member_id = ?1
        AND (
          EXISTS (SELECT 1 FROM room_report_group_participants gp WHERE gp.group_id = g.id AND gp.member_id = ?2)
          OR EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.reporter_member_id = ?2)
          OR EXISTS (SELECT 1 FROM room_reports r WHERE r.room_code = g.room_code AND r.target_member_id = ?2)
          OR EXISTS (SELECT 1 FROM member_recent_rooms mr WHERE mr.member_id = ?2 AND mr.room_code = g.room_code)
        )
      LIMIT 1
    `).bind(targetMemberId, actorId).first(),
    db.prepare(`
      SELECT 1 FROM room_report_groups g
      WHERE g.target_member_id = ?2
        AND EXISTS (SELECT 1 FROM room_reports r WHERE r.group_id = g.id AND r.reporter_member_id = ?1)
      LIMIT 1
    `).bind(targetMemberId, actorId).first(),
    db.prepare(`
      SELECT 1 FROM member_recent_rooms a
      JOIN member_recent_rooms b ON b.room_code = a.room_code
      WHERE a.member_id = ?2 AND b.member_id = ?1
      LIMIT 1
    `).bind(targetMemberId, actorId).first(),
  ]);
  if (groupConflict || reverseConflict || sharedRoom) throw new HttpError(403, "moderation_self_review");
}

/**
 * Resolves a room-report group for read-only detail lookup by canonical full UUID `id` OR exact
 * stored unique `short_code` (`RR-XXXX-XXXX`), enforcing recusal, account-class isolation, and R18.
 * Mutations (`claim`, `close`) MUST NOT use short codes and look up strictly by canonical full UUID.
 */
async function resolveDetailRoomReportGroup(
  db: D1Database,
  idOrCode: string,
  actorId: string,
): Promise<{ group: GroupRow; isRestricted: boolean }> {
  const selectSql = `
    SELECT g.*,
           CASE WHEN ${RESTRICTED_LIVE_SQL} THEN 1 ELSE 0 END AS live_restricted,
           c.names AS card_names,
           tm.handle AS target_handle,
           COALESCE(NULLIF(tm.display_name, ''), tm.handle) AS target_display_name,
           am.handle AS assignee_handle
    FROM room_report_groups g
    LEFT JOIN cards c ON c.id = g.card_id
    LEFT JOIN members tm ON tm.id = g.target_member_id
    LEFT JOIN members am ON am.id = g.assigned_to
  `;

  const shortCode = normalizeRoomReportShortCode(idOrCode);
  const g = shortCode
    ? await db.prepare(`${selectSql} WHERE g.short_code = ?`).bind(shortCode).first<GroupRow>()
    : await db.prepare(`${selectSql} WHERE g.id = ?`).bind(normalizeGroupUuid(idOrCode)).first<GroupRow>();
  if (!g) throw new HttpError(404, "room_report_not_found");
  const isRestricted = await assertReviewerCanAccessGroup(db, g, actorId);
  return { group: g, isRestricted };
}

export async function listRoomReportQueue(
  db: D1Database,
  actorId: string,
  opts: { tab: "open" | "closed" | "all"; q?: string; offset?: number; limit?: number; now: number },
) {
  const q = (opts.q ?? "").trim();
  if (opts.tab === "all" && !q) {
    throw new HttpError(400, "invalid_arguments");
  }
  const offset = Math.max(0, Math.min(30_000, Math.floor(opts.offset ?? 0)));
  const pageSize = Math.max(1, Math.min(PAGE_MAX, Math.floor(opts.limit ?? PAGE_DEFAULT)));

  let qSql = "";
  const qBinds: unknown[] = [];
  if (q) {
    const normalizedCode = normalizeRoomReportShortCode(q);
    if (normalizedCode) {
      qSql = " AND g.short_code = ?4";
      qBinds.push(normalizedCode);
    } else if (isUuid(q)) {
      qSql = " AND g.id = ?4";
      qBinds.push(q.toLowerCase());
    } else {
      return { items: [], total: 0, hasNext: false };
    }
  }

  const [blockedReason, scope] = await Promise.all([
    restrictedReason(db, actorId),
    reviewScope(db, actorId),
  ]);

  const statusSql = opts.tab === "open"
    ? "g.closed_at IS NULL AND "
    : opts.tab === "closed"
      ? "g.closed_at IS NOT NULL AND "
      : "";
  const whereSql = `${statusSql}${ROOM_REPORT_VISIBILITY_SQL}${qSql}`;
  // Exact unique-key lookups (`q` by short_code or UUID) match at most 1 row, so ordering by `g.id ASC`
  // avoids TEMP B-TREE while open/closed listings follow their dedicated partial indexes.
  const orderSql = q
    ? "ORDER BY g.id ASC"
    : opts.tab === "open"
      ? "ORDER BY g.due_at ASC, g.created_at ASC"
      : "ORDER BY g.closed_at DESC, g.id ASC";

  // 只對整個待處理分頁計數。指定短編號或 UUID 時不能用數字探知受限案件。
  // 同一次 COUNT 套用相同的測試範圍及迴避條件，列表與分頁仍只看可見列。
  const countBlocked = blockedReason !== null && opts.tab === "open" && !q;
  const countSql = countBlocked
    ? `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE ?2 = 0 AND ${RESTRICTED_LIVE_SQL}) AS blocked
       FROM room_report_groups g WHERE ${statusSql}${ROOM_REPORT_SCOPE_SQL}`
    : `SELECT COUNT(*) AS n FROM room_report_groups g WHERE ${whereSql}`;
  const baseBinds: unknown[] = [actorId, blockedReason === null ? 1 : 0, scope, ...qBinds];
  const limitParam = baseBinds.length + 1;
  const offsetParam = baseBinds.length + 2;

  // LEFT JOIN members & cards so deleted accounts/cards NEVER vanish from the queue!
  const [{ results }, totalRow] = await Promise.all([
    db.prepare(`
      SELECT g.*,
             CASE WHEN ${RESTRICTED_LIVE_SQL} THEN 1 ELSE 0 END AS live_restricted,
             c.names AS card_names,
             tm.handle AS target_handle,
             COALESCE(NULLIF(tm.display_name, ''), tm.handle) AS target_display_name,
             am.handle AS assignee_handle
      FROM room_report_groups g
      LEFT JOIN cards c ON c.id = g.card_id
      LEFT JOIN members tm ON tm.id = g.target_member_id
      LEFT JOIN members am ON am.id = g.assigned_to
      WHERE ${whereSql}
      ${orderSql}
      LIMIT ?${limitParam} OFFSET ?${offsetParam}
    `).bind(...baseBinds, pageSize + 1, offset).all<GroupRow>(),
    db.prepare(countSql).bind(...baseBinds).first<{ n: number; blocked?: number }>(),
  ]);

  const parseCardNames = (raw: string | null | undefined): Record<string, string> | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : null;
    } catch {
      return null;
    }
  };

  const hasNext = results.length > pageSize;
  const items = results.slice(0, pageSize).map((g) => ({
    id: g.id,
    shortCode: g.short_code ?? null,
    cardId: g.card_id,
    cardNames: parseCardNames(g.card_names),
    cardVersion: g.card_version,
    restricted: g.restricted === 1 || g.live_restricted === 1,
    targetHandle: g.target_handle ?? null,
    targetDisplayName: g.target_display_name ?? null,
    count: g.count,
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

  const blockedCount = totalRow?.blocked ?? 0;
  return {
    items, total: (totalRow?.n ?? items.length) - blockedCount, hasNext,
    ...(blockedCount && blockedReason ? { blockedCount, blockedReason } : {}),
  };
}

export async function getRoomReportDetail(
  db: D1Database,
  input: {
    groupId: string;
    actorId: string;
    offset?: number;
    limit?: number;
    now: number;
  },
) {
  const { group: g, isRestricted } = await resolveDetailRoomReportGroup(db, input.groupId, input.actorId);
  const offset = Math.max(0, Math.min(30_000, Math.floor(input.offset ?? 0)));
  const pageSize = Math.max(1, Math.min(DETAIL_REPORTS_MAX, Math.floor(input.limit ?? DETAIL_REPORTS_DEFAULT)));

  const [reportsRes, activeMute, targetMuteHistory] = await Promise.all([
    db.prepare(`
      SELECT id, reporter_code, reason, note, anchor_seq, abusive_flag, created_at, closed_at
      FROM room_reports
      WHERE group_id = ?
      ORDER BY created_at ASC, id ASC
      LIMIT ? OFFSET ?
    `).bind(g.id, pageSize + 1, offset).all<{
      id: string;
      reporter_code: string;
      reason: string;
      note: string;
      anchor_seq: number | null;
      abusive_flag: number;
      created_at: number;
      closed_at: number | null;
    }>(),
    roomMutedUntil(db, g.target_member_id, input.now),
    readTargetMuteHistory(db, g.target_member_id),
  ]);

  const reportsHasNext = reportsRes.results.length > pageSize;
  const pageReports = reportsRes.results.slice(0, pageSize);
  const pageIds = pageReports.map((r) => r.id);

  const evidenceRows = pageIds.length > 0
    ? (await db.prepare(`
        SELECT report_id, messages_json, created_at, expires_at, purged_at
        FROM room_report_evidence
        WHERE report_id IN (SELECT value FROM json_each(?))
      `).bind(JSON.stringify(pageIds)).all<{
        report_id: string;
        messages_json: string | null;
        created_at: number;
        expires_at: number;
        purged_at: number | null;
      }>()).results
    : [];

  const evidenceByReport = new Map(evidenceRows.map((e) => [e.report_id, e]));
  let hasUnpurgedEvidence = false;
  const reports = pageReports.map((r) => {
    const ev = evidenceByReport.get(r.id);
    const purged = !ev || ev.purged_at !== null || ev.messages_json === null;
    if (!purged) hasUnpurgedEvidence = true;
    let parsedEvidence: unknown = null;
    if (!purged && ev?.messages_json) {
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
      evidence: parsedEvidence,
    };
  });

  // Mandatory audit trail on EVERY detail/evidence read (never logs verbatim chat text!).
  await db.prepare(`
    INSERT INTO audit_log (id, subject_kind, subject_id, actor_member_id, actor_kind, action, reason, before_json, after_json, operation_id, created_at)
    VALUES (?, 'room_report', ?, ?, 'human', 'evidence_viewed', '', '{}', ?, ?, ?)
  `).bind(
    crypto.randomUUID(),
    g.id,
    input.actorId,
    JSON.stringify({ reportCount: reports.length, offset, hasUnpurgedEvidence }),
    crypto.randomUUID(),
    input.now,
  ).run();

  let cardNames: Record<string, string> | null = null;
  if (g.card_names) {
    try {
      const parsed = JSON.parse(g.card_names);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cardNames = parsed as Record<string, string>;
      }
    } catch {
      cardNames = null;
    }
  }

  return {
    id: g.id,
    shortCode: g.short_code ?? null,
    cardId: g.card_id,
    cardNames,
    cardVersion: g.card_version,
    restricted: isRestricted,
    roomEndedAt: g.room_ended_at,
    targetHandle: g.target_handle ?? null,
    targetDisplayName: g.target_display_name ?? null,
    targetRoomMuteUntil: activeMute === false ? undefined : activeMute,
    targetMuteHistory,
    count: g.count,
    revision: g.revision,
    createdAt: g.created_at,
    dueAt: g.due_at,
    assignedTo: g.assignee_handle ?? null,
    mine: g.assigned_to === input.actorId,
    canTakeOver: g.closed_at === null && g.assigned_to !== null && g.assigned_to !== input.actorId && g.due_at <= input.now,
    closedAt: g.closed_at,
    result: g.result,
    disposition: g.disposition,
    internalNote: g.internal_note,
    evidencePurged: g.evidence_purged_at !== null || (!hasUnpurgedEvidence && offset === 0 && !reportsHasNext),
    reports,
    reportsHasNext,
  };
}

export async function claimRoomReportGroup(
  db: D1Database,
  input: { groupId: string; actorId: string; revision: number; operationId: string; now: number },
) {
  // Mutations always require canonical full UUID `id` (never shortCode).
  const g = await db.prepare("SELECT * FROM room_report_groups WHERE id = ?")
    .bind(normalizeGroupUuid(input.groupId))
    .first<GroupRow>();
  if (!g) throw new HttpError(404, "room_report_not_found");
  await assertReviewerCanAccessGroup(db, g, input.actorId);

  const prior = await findAuditByOperation(db, input.actorId, input.operationId);
  if (prior) {
    if (prior.subject_kind === "room_report" && prior.subject_id === g.id && (prior.action === "claimed" || prior.action === "reclaimed")) {
      return { id: g.id, shortCode: g.short_code ?? null, revision: g.revision, claimed: true, replay: true };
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
    return { id: g.id, shortCode: g.short_code ?? null, revision: g.revision, claimed: true };
  }

  let results: D1Result[];
  try {
    results = await db.batch([
      db.prepare(`
        UPDATE room_report_groups
        SET assigned_to = ?1, claimed_at = ?2, revision = revision + 1
        WHERE id = ?3 AND closed_at IS NULL AND revision = ?4 AND ${groupAllowed}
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
        return { id: g.id, shortCode: g.short_code ?? null, revision: cur?.revision ?? g.revision, claimed: true, replay: true };
      }
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }

  if (!results[0]?.meta.changes) throw new HttpError(409, "moderation_conflict");
  return { id: g.id, shortCode: g.short_code ?? null, revision: g.revision + 1, claimed: true };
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
    checkCommunityAdmin?: () => Promise<boolean>;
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

  // Mutations always require canonical full UUID `id` (never shortCode).
  const g = await db.prepare("SELECT * FROM room_report_groups WHERE id = ?")
    .bind(normalizeGroupUuid(input.groupId))
    .first<GroupRow>();
  if (!g) throw new HttpError(404, "room_report_not_found");
  await assertReviewerCanAccessGroup(db, g, input.actorId);

  const structuredCode = `${input.result}:${input.disposition}`;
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
      (prior.reason ?? "") !== structuredCode ||
      (g.internal_note ?? "") !== input.internalNote ||
      JSON.stringify(prevAbusive) !== JSON.stringify(abusiveIds)
    ) {
      throw new HttpError(409, "moderation_conflict");
    }
    return {
      id: g.id,
      shortCode: g.short_code ?? null,
      result: input.result,
      disposition: input.disposition,
      evidencePurged: true,
      revision: g.revision,
      replay: true,
    };
  };

  const replayed = checkCloseReplay(await findAuditByOperation(db, input.actorId, input.operationId));
  if (replayed) return replayed;

  if (g.closed_at !== null || g.revision !== input.revision) {
    throw new HttpError(409, "moderation_conflict");
  }
  if (g.assigned_to !== null && g.assigned_to !== input.actorId) {
    throw new HttpError(409, "moderation_conflict");
  }

  // Unified staff-target protection: placing a room_mute sanction on an active reviewer requires manager/owner/admin!
  const muteDuration = dispositionMuteDuration(input.disposition);
  if (muteDuration !== null) {
    const targetIsStaff = await db
      .prepare("SELECT 1 FROM reviewers WHERE member_id = ? AND revoked_at IS NULL")
      .bind(g.target_member_id)
      .first();
    if (targetIsStaff) {
      const elevated = await resolveElevatedPrivilege(db, input.actorId, input.checkCommunityAdmin);
      if (!elevated) throw new HttpError(403, "moderation_forbidden");
    }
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

  // Option 1 (locked by owner 2026-12-25): ALWAYS purge BOTH verbatim evidence AND reporter notes
  // immediately in the same atomic transaction; audit_log stores ONLY structured reason code!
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
          evidence_purged_at = ?2,
          revision = revision + 1
      WHERE id = ?7 AND closed_at IS NULL AND revision = ?8 AND ${groupAllowed}
        AND (assigned_to IS NULL OR assigned_to = ?1)
    `).bind(
      input.actorId,
      input.now,
      input.result,
      input.disposition,
      input.internalNote,
      input.operationId,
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
      reason: structuredCode,
      before: { closedAt: null, revision: g.revision },
      after: {
        result: input.result,
        disposition: input.disposition,
        evidencePurged: true,
        ...(abusiveIds.length > 0 ? { abusiveReportIds: abusiveIds } : {}),
      },
      operationId: input.operationId,
      now: input.now,
    }),
    // Close reports AND clear reporter free-text notes (which may contain pasted chat quotes!).
    db.prepare(`
      UPDATE room_reports SET closed_at = ?1, note = ''
      WHERE group_id = ?2 AND closed_at IS NULL AND ${MINE}
    `).bind(input.now, g.id, auditId),
    db.prepare(`
      UPDATE room_report_evidence
      SET messages_json = NULL, purged_at = ?1
      WHERE group_id = ?2 AND purged_at IS NULL AND ${MINE}
    `).bind(input.now, g.id, auditId),
  ];

  // Flag dismissed abusive reports for reviewer audit history.
  if (abusiveIds.length > 0) {
    writes.push(
      db.prepare(`
        UPDATE room_reports SET abusive_flag = 1
        WHERE group_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND ${MINE}
      `).bind(g.id, JSON.stringify(abusiveIds), auditId),
    );
  }

  // Apply room_mute sanction atomically (only if target member still exists; never downgrade existing longer mute).
  if (muteDuration !== null) {
    const until = input.now + ROOM_MUTE_DURATION_MS[muteDuration];
    // A shorter sanction has its own history entry. Do not reapply the older
    // sanction under a reviewer who may no longer have access to this case.
    writes.push(
      db.prepare(`
        INSERT INTO room_mutes (member_id, duration, until, reason, by_member_id, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE ${MINE} AND EXISTS (SELECT 1 FROM members WHERE id = ?1 AND account_class = ?)
        ON CONFLICT(member_id) DO UPDATE SET
          duration = excluded.duration, until = excluded.until, reason = excluded.reason,
          by_member_id = excluded.by_member_id, created_at = excluded.created_at
        WHERE excluded.until >= room_mutes.until
      `).bind(g.target_member_id, muteDuration, until, structuredCode, input.actorId, input.now, auditId, g.target_account_class),
      db.prepare(`
        INSERT INTO room_mute_history (id, member_id, duration, until, reason, by_member_id, group_id, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
        WHERE ${MINE} AND EXISTS (SELECT 1 FROM members WHERE id = ?2 AND account_class = ?)
      `).bind(crypto.randomUUID(), g.target_member_id, muteDuration, until, structuredCode, input.actorId, g.id, input.now, auditId, g.target_account_class),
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
    shortCode: g.short_code ?? null,
    result: input.result,
    disposition: input.disposition,
    evidencePurged: true,
    revision: g.revision + 1,
  };
}

/**
 * Direct room-mute (manager / owner / communityAdmin ONLY; regular reviewers must act via case closure).
 * Enforces unified recusal + compare-and-swap on `(until, created_at)` so concurrent updates never clobber.
 */
export async function setRoomMute(
  db: D1Database,
  input: {
    memberId: string;
    duration: RoomMuteDuration;
    reason: string;
    actorId: string;
    operationId: string;
    checkCommunityAdmin?: () => Promise<boolean>;
    now: number;
  },
) {
  if (!isRoomMuteDuration(input.duration)) throw new HttpError(400, "invalid_arguments");
  await assertMuteTarget(db, input.actorId, input.memberId);
  const elevated = await resolveElevatedPrivilege(db, input.actorId, input.checkCommunityAdmin);
  if (!elevated) throw new HttpError(403, "moderation_forbidden");
  await assertNotRecusedForMember(db, input.actorId, input.memberId);

  const prior = await findAuditByOperation(db, input.actorId, input.operationId);
  if (prior) {
    const after = parseJsonObj(prior.after_json);
    if (
      prior.subject_kind === "room_mute" &&
      prior.subject_id === input.memberId &&
      prior.action === "mute" &&
      after.duration === input.duration
    ) {
      return { muted: true, duration: input.duration, until: after.until as number, replay: true };
    }
    throw new HttpError(409, "moderation_conflict");
  }

  const before = await db
    .prepare("SELECT duration, until, reason, created_at FROM room_mutes WHERE member_id = ?")
    .bind(input.memberId)
    .first<{ duration: RoomMuteDuration; until: number; reason: string; created_at: number }>();

  const until = input.now + ROOM_MUTE_DURATION_MS[input.duration];
  const structuredCode = `direct:room_mute_${input.duration}`;
  const auditId = crypto.randomUUID();
  const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";

  let results: D1Result[];
  try {
    const writeStmt = before
      ? db.prepare(`
          UPDATE room_mutes
          SET duration = ?1, until = ?2, reason = ?3, by_member_id = ?4, created_at = ?5
          WHERE member_id = ?6 AND until = ?7 AND created_at = ?8 AND ${targetAllowed("?4", "?6")}
        `).bind(input.duration, until, input.reason.slice(0, 500), input.actorId, input.now, input.memberId, before.until, before.created_at)
      : db.prepare(`
          INSERT OR IGNORE INTO room_mutes (member_id, duration, until, reason, by_member_id, created_at)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${targetAllowed("?5", "?1")}
        `).bind(input.memberId, input.duration, until, input.reason.slice(0, 500), input.actorId, input.now);

    results = await db.batch([
      writeStmt,
      auditStmtIfChanged(db, {
        id: auditId,
        subjectKind: "room_mute",
        subjectId: input.memberId,
        actorMemberId: input.actorId,
        actorKind: "human",
        action: "mute",
        reason: structuredCode,
        before: before ? { duration: before.duration, until: before.until } : {},
        after: { duration: input.duration, until },
        operationId: input.operationId,
        now: input.now,
      }),
      db.prepare(`
        INSERT INTO room_mute_history (id, member_id, duration, until, reason, by_member_id, group_id, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7
        WHERE ${MINE}
      `).bind(crypto.randomUUID(), input.memberId, input.duration, until, input.reason.slice(0, 500), input.actorId, input.now, auditId),
    ]);
  } catch (err) {
    if (/UNIQUE constraint/.test(String(err))) {
      const raced = await findAuditByOperation(db, input.actorId, input.operationId);
      if (raced && raced.subject_kind === "room_mute" && raced.subject_id === input.memberId && raced.action === "mute") {
        const after = parseJsonObj(raced.after_json);
        if (after.duration === input.duration) {
          return { muted: true, duration: input.duration, until: after.until as number, replay: true };
        }
      }
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }

  if (!results[0]?.meta.changes) throw new HttpError(409, "moderation_conflict");
  await bumpOp(db, "room_moderation", "mute", "success").catch(() => undefined);
  return { muted: true, duration: input.duration, until };
}

/**
 * Direct room-unmute (manager / owner / communityAdmin ONLY).
 * Uses compare-and-swap on `(until, created_at)` so a concurrent upgrade (e.g. 1h -> 7d)
 * causes `409 moderation_conflict` instead of deleting the new longer mute!
 * Also marks the cleared mute row(s) in `room_mute_history` with `cleared_at` so reversed
 * sanctions no longer count toward prior sanction history.
 */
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
  await assertMuteTarget(db, input.actorId, input.memberId);
  const elevated = await resolveElevatedPrivilege(db, input.actorId, input.checkCommunityAdmin);
  if (!elevated) throw new HttpError(403, "moderation_forbidden");

  const prior = await findAuditByOperation(db, input.actorId, input.operationId);
  if (prior) {
    if (prior.subject_kind === "room_mute" && prior.subject_id === input.memberId && prior.action === "unmute") {
      await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
      return { muted: false, replay: true };
    }
    throw new HttpError(409, "moderation_conflict");
  }

  // Read mute state BEFORE recusal check: if there is no mute to clear, return the identical
  // `{ muted: false }` response regardless of whether any report exists (zero probing oracle!).
  const before = await db
    .prepare("SELECT until, reason, created_at FROM room_mutes WHERE member_id = ?")
    .bind(input.memberId)
    .first<{ until: number; reason: string; created_at: number }>();
  if (!before) {
    await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
    return { muted: false };
  }

  await assertNotRecusedForMember(db, input.actorId, input.memberId);

  const auditId = crypto.randomUUID();
  const MINE = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
  let results: D1Result[];
  try {
    results = await db.batch([
      db.prepare(`DELETE FROM room_mutes WHERE member_id = ?1 AND until = ?2 AND created_at = ?3 AND ${targetAllowed("?4", "?1")}`)
        .bind(input.memberId, before.until, before.created_at, input.actorId),
      auditStmtIfChanged(db, {
        id: auditId,
        subjectKind: "room_mute",
        subjectId: input.memberId,
        actorMemberId: input.actorId,
        actorKind: "human",
        action: "unmute",
        reason: "direct:unmute",
        before: { until: before.until },
        after: { muted: false },
        operationId: input.operationId,
        now: input.now,
      }),
      db.prepare(`
        UPDATE room_mute_history
        SET cleared_at = ?1
        WHERE member_id = ?2 AND cleared_at IS NULL AND (created_at = ?3 OR until > ?1)
          AND ${MINE}
      `).bind(input.now, input.memberId, before.created_at, auditId),
    ]);
  } catch (err) {
    if (/UNIQUE constraint/.test(String(err))) {
      const raced = await findAuditByOperation(db, input.actorId, input.operationId);
      if (raced && raced.subject_kind === "room_mute" && raced.subject_id === input.memberId && raced.action === "unmute") {
        await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
        return { muted: false, replay: true };
      }
      throw new HttpError(409, "moderation_conflict");
    }
    throw err;
  }

  if (!results[0]?.meta.changes) throw new HttpError(409, "moderation_conflict");
  await bumpOp(db, "room_moderation", "unmute", "success").catch(() => undefined);
  return { muted: false };
}
