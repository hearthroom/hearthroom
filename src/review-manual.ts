import { staffLabel, type ReviewerNames } from "./reviewer-name";
import { auditStmtIfChanged } from "./audit";
import { cardAuthorMemberSql, memberNsfw } from "./members";
import { CLAIM_TTL_MS, NEW_CARD, NOT_WITHDRAWING, REVIEW_NOTE_MAX, assertReviewNotWithdrawn, resetQueueCountsMemo } from "./review";
import { NOT_DROPPED } from "./review-drop";
import { HttpError } from "./types";

export interface ManualReviewView {
  transferId: string;
  by: string | null;
  at: number;
  reason: string;
}

type Action = "handover" | "return";
const auditKey = (id: string, action: Action, token: string) => `review-manual:${action}:${id}:${token}`;

export const MANUAL_AUDIT_JOIN = "LEFT JOIN audit_log mh ON mh.id='review-manual:handover:'||s.id||':'||s.manual_review_id LEFT JOIN members mm ON mm.id=mh.actor_member_id";
export const MANUAL_AUDIT_FIELDS = "s.manual_review_id, mh.created_at AS manual_at, mh.reason AS manual_reason, mh.actor_member_id AS manual_actor, COALESCE(NULLIF(mm.display_name,''),mm.handle) AS manual_by";
export const reviewCardAuthor = (cardId: string, memberId: string) => `(
  EXISTS(SELECT 1 FROM review_submissions own_s INDEXED BY idx_submissions_card
    JOIN hosting_versions own_v ON own_v.submission_id=own_s.id WHERE own_s.card_id=${cardId} AND own_v.member_id=${memberId})
  OR EXISTS(SELECT 1 FROM cards own_c WHERE own_c.id=${cardId} AND ${cardAuthorMemberSql("own_c")}=${memberId})
)`;
export const canSeeManualReview = (submission: string, member: string) =>
  `NOT ${reviewCardAuthor(`${submission}.card_id`, member)}
   AND (${submission}.rating IS NOT 'R' OR EXISTS(SELECT 1 FROM members v WHERE v.id=${member} AND v.age_verified_at IS NOT NULL))`;

export async function assertNotReviewCardAuthor(db: D1Database, cardId: string | number, memberId: string) {
  const own = await db.prepare(`SELECT ${reviewCardAuthor("?1", "?2")} AS own`).bind(cardId, memberId).first<{ own: number }>();
  if (own?.own) throw new HttpError(403, "review_own_card");
}
export interface ManualReviewRow {
  manual_review_id: string | null;
  manual_at: number | null;
  manual_reason: string | null;
  manual_actor: string | null;
  manual_by: string | null;
}

export const manualReviewView = (row: ManualReviewRow, names?: ReviewerNames): ManualReviewView | null =>
  row.manual_review_id && row.manual_at !== null && row.manual_reason !== null
    ? { transferId: row.manual_review_id, by: staffLabel(names, row.manual_actor, row.manual_by)?.slice(0, 80) ?? null, at: row.manual_at, reason: row.manual_reason }
    : null;

export async function activeManualReview(db: D1Database, id: string, memberId: string, names?: ReviewerNames): Promise<ManualReviewView | null> {
  const row = await db.prepare(`SELECT ${MANUAL_AUDIT_FIELDS} FROM review_submissions s ${MANUAL_AUDIT_JOIN}
    WHERE s.id=?1 AND s.manual_review_id IS NOT NULL AND ${canSeeManualReview("s", "?2")}`)
    .bind(id, memberId).first<ManualReviewRow>();
  return row ? manualReviewView(row, names) : null;
}

export async function manualReviewHistory(db: D1Database, cardId: string, reviewerId: string, names?: ReviewerNames) {
  const rows = await db.prepare(`SELECT e.actor_member_id AS staffId, e.action, a.reason, '' AS beforeValue, '' AS afterValue, e.at,
    COALESCE(NULLIF(m.display_name,''),m.handle) AS actor
    FROM review_events e INDEXED BY idx_review_events_card_time
    JOIN review_submissions s ON s.id=e.submission_id
    JOIN audit_log a ON a.id=e.event_key
    LEFT JOIN members m ON m.id=e.actor_member_id
    WHERE e.card_id=?1 AND e.action IN ('review_manual_handover','review_manual_return')
      AND ${canSeeManualReview("s", "?2")}
    ORDER BY e.at DESC LIMIT 100`).bind(cardId, reviewerId)
    .all<{ action: string; reason: string; beforeValue: string; afterValue: string; at: number; staffId: string | null; actor: string | null }>();
  return rows.results.map(({staffId,actor,...event}) => ({ ...event, actor: staffLabel(names, staffId, actor) }));
}

export async function assertNewReviewLane(db: D1Database, id: string, access?: { memberId: string; read?: boolean; approveGeneration?: string }): Promise<void> {
  const row = await db.prepare(`SELECT s.flip_of IS NULL AND s.manual_review_id IS NULL AND ${NEW_CARD("s", true)} AND (
    s.status='pending' AND ${NOT_WITHDRAWING} AND ${NOT_DROPPED("s")}
      AND NOT EXISTS(SELECT 1 FROM work_review_decisions d WHERE d.submission_id=s.id)
    OR ?2 AND s.status IN ('pending','approved','rejected')
      AND EXISTS(SELECT 1 FROM review_stamps st WHERE st.submission_id=s.id AND st.member_id=?3)
    OR ?4 IS NOT NULL AND s.status IN ('pending','approved')
      AND EXISTS(SELECT 1 FROM work_review_decisions d JOIN review_stamps st ON st.submission_id=d.submission_id
        WHERE d.submission_id=s.id AND st.member_id=?3 AND st.verdict='approve' AND st.claim_generation=?4)
    ) AS allowed FROM review_submissions s WHERE s.id=?1`)
    .bind(id, Number(!!access?.read), access?.memberId ?? null, access?.approveGeneration ?? null).first<{ allowed: number }>();
  if (!row) throw new HttpError(404, "submission not found");
  if (!row.allowed) throw new HttpError(409, "review_lane_conflict");
}

interface Receipt { actor_member_id: string; created_at: number; reason: string; name: string | null }

export async function moveManualReview(db: D1Database, input: {
  id: string;
  memberId: string;
  action: Action;
  transferId: unknown;
  reason?: unknown;
  now: number;
}, names?: ReviewerNames) {
  const { id, memberId, action, now, transferId } = input;
  const handover = action === "handover";
  if (typeof transferId !== "string" || !/^[0-9a-f-]{36}$/i.test(transferId)) {
    throw new HttpError(409, handover ? "claim changed" : "review_lane_conflict");
  }
  const reason = handover && typeof input.reason === "string" ? input.reason.trim() : "";
  if (handover && (!reason || reason.length > REVIEW_NOTE_MAX)) {
    throw new HttpError(400, "review_handover_reason_invalid", undefined, { field: "reason" });
  }
  const operationId = auditKey(id, action, transferId);
  const kind = handover ? "review_manual_handover" : "review_manual_return";
  const expiry = now - CLAIM_TTL_MS;
  const transition = handover
    ? "s.manual_review_id IS NULL AND s.claimed_by=?3 AND s.claim_generation=?4 AND s.claimed_at>?5"
    : "s.manual_review_id=?4 AND (s.claimed_by IS NULL OR s.claimed_by=?3 OR s.claimed_at<=?5)";

  const [changed, , , receipt] = await db.batch<Receipt>([
    db.prepare(`UPDATE review_submissions AS s SET manual_review_id=?1, claimed_by=NULL, claimed_at=NULL, claim_generation=''
      WHERE s.id=?2 AND s.status='pending' AND s.flip_of IS NULL AND ${NEW_CARD("s", true)}
      AND ${NOT_WITHDRAWING} AND ${NOT_DROPPED("s")} AND ${transition}
      AND NOT ${reviewCardAuthor("s.card_id", "?3")}
      AND EXISTS(SELECT 1 FROM reviewers r WHERE r.member_id=?3 AND r.revoked_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM review_agents a WHERE a.member_id=?3 AND a.revoked_at IS NULL)
      AND (s.rating IS NOT 'R' OR EXISTS(SELECT 1 FROM members m WHERE m.id=?3 AND m.age_verified_at IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM review_holds h WHERE h.card_id=s.card_id)
      AND NOT EXISTS(SELECT 1 FROM work_review_decisions d WHERE d.submission_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM review_stamps st WHERE st.submission_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM audit_log a WHERE a.id=?6)`)
      .bind(handover ? transferId : null, id, memberId, transferId, expiry, operationId),
    auditStmtIfChanged(db, {
      id: operationId, subjectKind: "review_submission", subjectId: id, actorMemberId: memberId, actorKind: "human",
      action: kind, reason, before: { lane: handover ? "new" : "manual" },
      after: { lane: handover ? "manual" : "new" }, operationId, now,
    }),
    db.prepare(`INSERT INTO review_events (event_key,spec_version,submission_id,card_id,at,action,from_state,to_state,actor_kind,actor_member_id)
      SELECT ?1,1,s.id,s.card_id,?2,?3,?4,?5,'reviewer',?6 FROM review_submissions s WHERE s.id=?7 AND changes()>0`)
      .bind(operationId, now, kind, handover ? "new" : "manual", handover ? "manual" : "new", memberId, id),
    db.prepare(`SELECT a.actor_member_id,a.created_at,a.reason,COALESCE(NULLIF(m.display_name,''),m.handle) AS name
      FROM audit_log a LEFT JOIN members m ON m.id=a.actor_member_id JOIN review_submissions s ON s.id=?2
      WHERE a.id=?1 AND ${canSeeManualReview("s", "?3")}`).bind(operationId,id,memberId),
  ]);
  const result = receipt.results[0];
  if (!result) {
    await assertReviewNotWithdrawn(db, id);
    const row = await db.prepare(`SELECT s.rating, EXISTS(SELECT 1 FROM review_holds h WHERE h.card_id=s.card_id) AS held,
      ${reviewCardAuthor("s.card_id", "?2")} AS own
      FROM review_submissions s WHERE s.id=?1`).bind(id,memberId).first<{ rating: string | null; held: number; own: number }>();
    if (!row) throw new HttpError(404, "submission not found");
    if (row.own) throw new HttpError(403, "review_own_card");
    if (row.rating === "R" && (await memberNsfw(db, memberId)).ageVerifiedAt === null) throw new HttpError(403, "age_verification_required");
    if (row.held) throw new HttpError(409, "review_held");
    throw new HttpError(409, "review_lane_conflict");
  }
  if (result.actor_member_id !== memberId || result.reason !== reason) throw new HttpError(409, "review_lane_conflict");

  if (changed.meta.changes) resetQueueCountsMemo();
  return {
    id,
    lane: handover ? "manual" : "new",
    manualReview: handover ? { transferId, by: staffLabel(names, result.actor_member_id, result.name)?.slice(0, 80) ?? null, at: result.created_at, reason } : null,
  };
}
