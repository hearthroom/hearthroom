import { RATING_OTHER, RATING_TOPICS, R18_LOCK_ERROR, type Rating, type RatingLock, type RatingResult } from "../shared/content-rating";
import { cardAuthorMemberSql } from "./members";
import { bumpOp } from "./ops-metrics";
import { HttpError } from "./types";

const adultOptions = [...RATING_TOPICS.flatMap(({ options }) => options), ...RATING_OTHER.options]
  .filter(({ rating }) => rating === "R").map(({ id }) => `'${id}'`).join(",");

const storedR18 = (column: string) => `COALESCE(json_extract(${column}, '$.rating')='R',
  EXISTS (SELECT 1 FROM json_each(${column}, '$.topics') WHERE value IN (${adultOptions}))
  OR json_extract(${column}, '$.other') IN (${adultOptions}))`;

interface AuthorRatingState {
  answers: string | null;
  ratingFloor: Rating | null;
  ratingLock: RatingLock | null;
}

// Look only at this owner's draft, community card and most recent committed submission.
// Unapproved share placeholders, including withdrawn first submissions, carry an R for the reader's age gate.
export function authorRatingStateSql(member: string, provider: string, role: string): string {
  return `WITH owner_work AS (
    SELECT id FROM works WHERE source_provider=${provider} AND source_role_id=${role} AND member_id=${member}
  ), latest AS (
    SELECT v.rating, v.created_at, s.status FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
    WHERE v.work_id=(SELECT id FROM owner_work)
    ORDER BY v.created_at DESC, v.rowid DESC LIMIT 1
  ), stored AS (
    SELECT d.answers, d.updated_at, ${storedR18("d.answers")} AS adult,
      json_extract(d.answers, '$.reviewedLower')=1 AS cleared,
      json_extract(d.answers, '$.rating')='R' AS confirmedR18
    FROM rating_drafts d WHERE d.member_id=${member} AND d.provider=${provider} AND d.role_id=${role}
  )
  SELECT CASE WHEN d.cleared OR (d.adult AND NOT COALESCE(d.confirmedR18,0) AND f.rating IS NOT 'R' AND d.updated_at<=f.set_at)
    THEN NULL ELSE d.answers END AS answers,
    f.rating AS ratingFloor,
    CASE
      WHEN f.rating='R' THEN 'reviewer'
      WHEN c.rating='R' AND (c.approved_version_id IS NOT NULL OR c.status='approved'
        OR (c.registered_at>0 AND (l.rating IS NULL OR l.rating='R'))) THEN 'author'
      WHEN l.rating='R' AND (l.status='pending' OR l.created_at>COALESCE(f.set_at,-1)) THEN 'author'
      WHEN d.adult AND NOT COALESCE(d.cleared,0) AND (d.confirmedR18 OR d.updated_at>COALESCE(f.set_at,-1)) THEN 'author'
    END AS ratingLock
  FROM (SELECT 1)
  LEFT JOIN cards c ON c.provider=${provider} AND c.source_role_id=${role} AND ${cardAuthorMemberSql("c")}=${member}
  LEFT JOIN review_rating_floors f ON f.card_id=c.id
  LEFT JOIN stored d ON 1
  LEFT JOIN latest l ON 1`;
}

const stateSql = authorRatingStateSql("?1", "?2", "?3");

export async function authorRatingState(db: D1Database, memberId: string, provider: string, roleId: string) {
  return (await db.prepare(stateSql).bind(memberId, provider, roleId).first<AuthorRatingState>())!;
}

export function authorRatingFields({ ratingFloor, ratingLock }: AuthorRatingState) {
  return { ...(ratingFloor ? { ratingFloor } : {}), ...(ratingLock ? { ratingLock } : {}) };
}

export async function rejectRatingDowngrade(db: D1Database, operation: "draft" | "submit", reason: RatingLock) {
  await bumpOp(db, "rating_correction", operation, "denied");
  throw new HttpError(409, R18_LOCK_ERROR, undefined, { reason });
}

export async function assertAuthorSubmissionRating(
  db: D1Database, memberId: string, provider: string, roleId: string, rating: Rating, operationId?: string,
) {
  const state = await authorRatingState(db, memberId, provider, roleId);
  if (rating !== "R" && state.ratingLock) {
    const completed = operationId && await db.prepare(`SELECT 1 FROM hosting_versions
      WHERE member_id=? AND operation_id=? AND provider=? AND source_role_id=? AND submission_id IS NOT NULL`)
      .bind(memberId, operationId, provider, roleId).first();
    if (!completed) await rejectRatingDowngrade(db, "submit", state.ratingLock);
  }
  return state;
}

// The version commit and draft lock share the same transaction. A reviewer
// correction then clears this marker in its own audited transaction.
export function rememberSubmittedR18(
  db: D1Database, memberId: string, provider: string, roleId: string, result: RatingResult, submissionId: string, now: number,
) {
  return db.prepare(`INSERT INTO rating_drafts (member_id,provider,role_id,answers,updated_at)
    SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM review_submissions WHERE id=?)
    ON CONFLICT(member_id,provider,role_id) DO UPDATE SET answers=excluded.answers,updated_at=excluded.updated_at`)
    .bind(memberId, provider, roleId, JSON.stringify({ ...result.answers, rating: "R" }), now, submissionId);
}

export function clearAuthorR18Draft(db: D1Database, cardId: number, rating: Rating, auditId: string) {
  return db.prepare(`UPDATE rating_drafts SET answers=json_set(answers,'$.reviewedLower',1)
    WHERE ? IS NOT 'R' AND ${storedR18("answers")} AND (member_id,provider,role_id)=(
      SELECT ${cardAuthorMemberSql("c")},c.provider,c.source_role_id FROM cards c WHERE c.id=?
    ) AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`).bind(rating, cardId, auditId);
}

export async function writeAuthorRatingDraft(db: D1Database, memberId: string, provider: string, roleId: string, result: RatingResult, now: number) {
  const [write, read] = await db.batch<AuthorRatingState>([
    db.prepare(`INSERT INTO rating_drafts (member_id, provider, role_id, answers, updated_at)
      SELECT ?1,?2,?3,?4,?5 WHERE ?6='R' OR (SELECT ratingLock FROM (${stateSql})) IS NULL
      ON CONFLICT (member_id, provider, role_id) DO UPDATE SET answers=excluded.answers, updated_at=excluded.updated_at`)
      .bind(memberId, provider, roleId, JSON.stringify({ ...result.answers, rating: result.rating }), now, result.rating),
    db.prepare(stateSql).bind(memberId, provider, roleId),
  ]);
  const state = read!.results[0]!;
  if (!write!.meta.changes) await rejectRatingDowngrade(db, "draft", state.ratingLock!);
  return { ...result, ...authorRatingFields(state) };
}
