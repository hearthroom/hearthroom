import { RATINGS, isRating, type Rating } from "../shared/content-rating";
import { HttpError } from "./types";
import { clearAuthorR18Draft } from "./author-rating";
import { bumpOp } from "./ops-metrics";
import { CLAIM_TTL_MS, NOT_WITHDRAWING } from "./review";
import { cardAuthorMemberSql } from "./members";
import { NOT_DROPPED } from "./review-drop";

/**
 * 審核員更正分級：作者自填分級不符時改成正確分級，寫稽核，並設成這張卡的分級下限。
 * R18 下限拒絕作者調低。其他下限沿用送審自動提級。
 */
const rank = (r: string) => RATINGS.indexOf(r as Rating);

/** SQL 裡比分級高低用（G < P < PG12 < PG15 < R；NULL 與其他值最低） */
export const RATING_RANK_SQL = (col: string) => `(CASE ${col} WHEN 'G' THEN 0 WHEN 'P' THEN 1 WHEN 'PG12' THEN 2 WHEN 'PG15' THEN 3 WHEN 'R' THEN 4 ELSE -1 END)`;

/** 套用這張卡的分級下限：問卷分級比下限低就提到下限 */
export function applyRatingFloor(rating: Rating, floor: string | null): Rating {
  return floor && isRating(floor) && rank(floor) > rank(rating) ? floor : rating;
}

interface RatingFloor {
  rating: string;
  setAt: number;
}

async function readFloor(db: D1Database, cardId: number | string) {
  return db.prepare("SELECT rating,set_at AS setAt FROM review_rating_floors WHERE card_id=?").bind(cardId).first<RatingFloor>();
}

export async function floorForCard(db: D1Database, cardId: number | string): Promise<string | null> {
  return (await readFloor(db, cardId))?.rating ?? null;
}

interface ExpectedRating {
  rating: unknown;
  status: unknown;
  approvedVersionId: unknown;
  floor: unknown;
  floorSetAt: unknown;
}

interface RatingClaim {
  reviewId: string;
  generation: string;
}

function ratingClaimCondition(cardId: string | number, memberId: string, claim: RatingClaim, now: number) {
  return {
    sql: `EXISTS (SELECT 1 FROM review_submissions s JOIN members m ON m.id=s.claimed_by JOIN cards c ON c.id=s.card_id
      WHERE s.id=? AND s.card_id=? AND s.claim_generation=? AND s.claimed_by=? AND s.status='pending'
      AND s.claimed_at IS NOT NULL AND (s.claimed_at>? OR s.flip_by=s.claimed_by)
      AND (s.rating IS NOT 'R' OR m.age_verified_at IS NOT NULL)
      AND ${NOT_WITHDRAWING} AND ${NOT_DROPPED("s")}
      AND NOT EXISTS (SELECT 1 FROM review_holds h WHERE h.card_id=s.card_id)
      AND NOT EXISTS (SELECT 1 FROM review_stamps st WHERE st.submission_id=s.id AND st.member_id=m.id)
      AND ${cardAuthorMemberSql("c")}<>m.id
      AND NOT EXISTS (SELECT 1 FROM hosting_versions v WHERE v.card_id=s.card_id AND v.member_id=m.id))`,
    values: [claim.reviewId, cardId, claim.generation, memberId, now - CLAIM_TTL_MS],
  };
}

export async function isRatingClaimActive(db: D1Database, cardId: string | number, memberId: string, claim: RatingClaim, now: number): Promise<boolean> {
  const guard = ratingClaimCondition(cardId, memberId, claim, now);
  return !!await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first();
}

type CorrectionInput = { cardId: number; rating: unknown; reason: unknown; memberId: string; operationId: string; now: number; claim?: RatingClaim; requirePublished: boolean; expected?: ExpectedRating };

async function completedRating(db: D1Database, input: CorrectionInput, rating: Rating) {
  const done = await db.prepare("SELECT before_json,after_json,subject_id,action FROM audit_log WHERE actor_member_id=? AND operation_id=?")
    .bind(input.memberId, input.operationId).first<{ before_json: string; after_json: string; subject_id: string; action: string }>();
  if (!done) return null;
  if (done.action !== "rating_correction" || done.subject_id !== String(input.cardId)) throw new HttpError(409, "moderation_conflict");
  const after = JSON.parse(done.after_json) as { rating?: string; lockOnly?: boolean };
  if (after.rating !== rating) throw new HttpError(409, "moderation_conflict");
  return { cardId: done.subject_id, before: JSON.parse(done.before_json), rating, floor: rating, lockOnly: !!after.lockOnly };
}

export async function correctRating(db: D1Database, input: CorrectionInput) {
  if (!isRating(input.rating)) throw new HttpError(400, "invalid_arguments", undefined, { field: "rating" });
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(input.operationId)) throw new HttpError(400, "invalid_arguments", undefined, { field: "operationId" });
  if (!reason || reason.length > 500) throw new HttpError(400, "invalid_arguments", undefined, { field: "reason" });
  const card = await db.prepare("SELECT c.id,c.status,c.rating,c.approved_version_id,(SELECT v.rating FROM hosting_versions v WHERE v.version_id=c.approved_version_id) AS version_rating FROM cards c WHERE c.id=?")
    .bind(input.cardId).first<{ id: number; status: string; rating: string | null; approved_version_id: string | null; version_rating: string | null }>();
  if (!card) throw new HttpError(404, "card not found");
  if (input.requirePublished && card.status !== "approved") throw new HttpError(409, "review_rating_claim_required");
  const replay = await completedRating(db, input, input.rating);
  if (replay) return replay;
  if (input.claim && !await isRatingClaimActive(db, card.id, input.memberId, input.claim, input.now)) {
    throw new HttpError(409, "review_rating_claim_required");
  }
  const prior = await readFloor(db, card.id);
  const floor = prior?.rating ?? null;
  const floorSetAt = prior?.setAt ?? null;
  const expected = input.expected;
  if (expected && (expected.rating !== card.rating || expected.status !== card.status
    || expected.approvedVersionId !== card.approved_version_id || expected.floor !== floor || expected.floorSetAt !== floorSetAt)) {
    throw new HttpError(409, "moderation_conflict");
  }
  // 分級和下限都已經是這一級才算沒變；分級一樣但下限不同（含沒有下限）＝只鎖定下限，卡片分級不動
  if (card.rating === input.rating && floor === input.rating) {
    await bumpOp(db, "rating_correction", "correct", "unchanged");
    throw new HttpError(409, "rating_unchanged");
  }
  const lockOnly = card.rating === input.rating;
  const before = { rating: card.rating, versionRating: card.version_rating, floor };
  const after = { rating: input.rating, versionRating: card.approved_version_id ? input.rating : null, floor: input.rating, lockOnly };
  const auditId = crypto.randomUUID();
  // 後面每一句都以「這次的稽核列真的寫進去了」為條件：同一個 operation 併發重送時，只有寫進稽核的那一次會改資料
  const mine = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
  const sqlRank = RATING_RANK_SQL;
  const claim = input.claim ? ratingClaimCondition(card.id, input.memberId, input.claim, input.now) : null;
  const batch = await db.batch([
    db.prepare(`INSERT INTO audit_log (id, subject_kind, subject_id, actor_member_id, actor_kind, action, reason, before_json, after_json, operation_id, created_at)
      SELECT ?, 'card', ?, ?, 'human', 'rating_correction', ?, ?, ?, ?, ? FROM cards c
      WHERE c.id=? AND c.status=? AND c.approved_version_id IS ? AND c.rating IS ?
        AND (SELECT f.rating FROM review_rating_floors f WHERE f.card_id=c.id) IS ?
        AND (SELECT f.set_at FROM review_rating_floors f WHERE f.card_id=c.id) IS ?
        AND ${cardAuthorMemberSql("c")}<>?
        AND (? IS NOT 'R' AND c.rating IS NOT 'R'
          AND NOT EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending' AND s.rating='R')
          OR EXISTS(SELECT 1 FROM members WHERE id=? AND age_verified_at IS NOT NULL))
        ${claim ? `AND ${claim.sql}` : ""}
      ON CONFLICT(actor_member_id, operation_id) DO NOTHING`)
      .bind(auditId, String(card.id), input.memberId, reason, JSON.stringify(before), JSON.stringify(after), input.operationId, input.now,
        card.id, card.status, card.approved_version_id, card.rating, floor, floorSetAt, input.memberId, input.rating, input.memberId, ...(claim?.values ?? [])),
    // 作品管理的卡片歷程看得到這次更正
    db.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id)
      SELECT ?,provider,source_role_id,?,?,?,?,?,?,? FROM cards WHERE id=? AND ${mine} ON CONFLICT(actor,operation_id) DO NOTHING`)
      .bind(crypto.randomUUID(), input.memberId, lockOnly ? "rating_floor" : "rating", reason, (lockOnly ? floor : card.rating) ?? "", input.rating, input.now, input.operationId, card.id, auditId),
    // 先設下限：卡片與待審單的 trigger 都看這張表
    db.prepare(`INSERT INTO review_rating_floors (card_id, rating, reason, set_by, set_at) SELECT ?,?,?,?,? WHERE ${mine}
      ON CONFLICT(card_id) DO UPDATE SET rating=excluded.rating, reason=excluded.reason, set_by=excluded.set_by, set_at=excluded.set_at`)
      .bind(card.id, input.rating, reason, input.memberId, input.now, auditId),
    clearAuthorR18Draft(db, Number(card.id), input.rating, auditId),
    db.prepare(`UPDATE cards SET rating=? WHERE id=? AND ${mine}`).bind(input.rating, card.id, auditId),
    db.prepare(`UPDATE hosting_versions SET rating=? WHERE version_id=? AND ${mine}`).bind(input.rating, card.approved_version_id, auditId),
    // 這張卡其他版本（舊的上架版本、還沒送審完的版本）低於下限的也提上來，退回舊版時才不會帶回低分級
    db.prepare(`UPDATE hosting_versions SET rating=? WHERE card_id=? AND ${sqlRank("rating")} < ${sqlRank("?")} AND ${mine}`).bind(input.rating, String(card.id), input.rating, auditId),
    // R18 由審核員調低時，待審版本也一起調整，避免核准時把 R18 寫回。
    db.prepare(`UPDATE hosting_versions SET rating=?1 WHERE card_id=?2 AND rating='R' AND ?1<>'R'
      AND submission_id IN (SELECT id FROM review_submissions WHERE card_id=?2 AND status='pending' AND rating='R') AND ${mine}`)
      .bind(input.rating, String(card.id), auditId),
    db.prepare(`WITH rating_update AS (
      SELECT s.id, (?1='R' AND s.flip_of IS NULL AND s.claimed_by IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM members m WHERE m.id=s.claimed_by AND m.age_verified_at IS NOT NULL
      )) AS clear_claim
      FROM review_submissions s WHERE s.card_id=?2 AND s.status='pending' AND (${sqlRank("s.rating")} < ${sqlRank("?1")} OR (s.rating='R' AND ?1<>'R')) AND ${mine}
    )
    UPDATE review_submissions AS s SET rating=?1,
      claimed_by=CASE WHEN u.clear_claim THEN NULL ELSE s.claimed_by END,
      claimed_at=CASE WHEN u.clear_claim THEN NULL ELSE s.claimed_at END,
      claim_generation=CASE WHEN u.clear_claim THEN '' ELSE s.claim_generation END
    FROM rating_update u WHERE u.id=s.id`)
      .bind(input.rating, card.id, auditId),
  ]);
  if (!batch[0]?.meta.changes) {
    const replay = await completedRating(db, input, input.rating);
    if (replay) return replay;
    if (input.claim && !await isRatingClaimActive(db, card.id, input.memberId, input.claim, input.now)) {
      throw new HttpError(409, "review_rating_claim_required");
    }
    throw new HttpError(409, "moderation_conflict");
  }
  await bumpOp(db, "rating_correction", "correct", "applied");
  return { cardId: String(card.id), before, rating: input.rating, floor: input.rating, lockOnly };
}
