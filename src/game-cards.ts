import type { GameRoleProjection } from "./game-contract";
import { auditStmtIfChanged } from "./audit";
import { cardsByIds } from "./cards";
import { effectiveCover, type CoverFlags } from "./cover-sensitive";
import { CLAIM_TTL_MS, claimIsLive, flipReviewAgeAllowed, NOT_WITHDRAWING } from "./review";
import { NOT_DROPPED } from "./review-drop";
import { canSeeManualReview } from "./review-manual";
import type { ProviderId } from "./providers";
import { NOT_REVIEWER_DELETED } from "./reviewer-card-visibility";
import { HttpError, pickLocale, type Env, type Localized } from "./types";
import { filterPublicRows } from "./work-read";

export function gameSubmissionStatements(
  db: D1Database, input: { cardId: string; versionId: string; submissionId: string; projection: GameRoleProjection; now: number },
): D1PreparedStatement[] {
  const { cardId, versionId, submissionId, projection, now } = input;
  const result: D1PreparedStatement[] = [];
  if (projection.eligible && projection.engine) {
    result.push(db.prepare(`INSERT INTO card_game_reviews(version_id,card_id,engine,how_to_play,status,generation,created_at,promo_images,author_tags)
      SELECT ?,?,?,'','pending',?,?,?,? WHERE EXISTS(SELECT 1 FROM hosting_versions WHERE version_id=? AND submission_id=?)
      ON CONFLICT(version_id) DO NOTHING`).bind(versionId, cardId, projection.engine, crypto.randomUUID(), now,
        JSON.stringify(projection.promoImages ?? []), JSON.stringify(projection.gameTags ?? []), versionId, submissionId));
  } else if (projection.eligible === false) {
    result.push(db.prepare(`UPDATE card_game_reviews SET status='none',generation=? WHERE version_id=? AND status<>'none'
      AND EXISTS(SELECT 1 FROM hosting_versions WHERE version_id=? AND submission_id=?)`)
      .bind(crypto.randomUUID(), versionId, versionId, submissionId));
  }
  if (projection.components.length) {
    result.push(db.prepare(`INSERT OR IGNORE INTO card_component_declarations(version_id,id,component_version,source,commit_sha,manifest_sha)
      SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.version'),json_extract(value,'$.source'),
             json_extract(value,'$.commit'),json_extract(value,'$.manifestSha256')
      FROM json_each(?) WHERE EXISTS(SELECT 1 FROM hosting_versions WHERE version_id=? AND submission_id=?)`)
      .bind(versionId, JSON.stringify(projection.components), versionId, submissionId));
  }
  return result;
}

const latestSubmittedVersion = (cardId: "g.card_id" | "c.id") => `(
  SELECT v.version_id FROM hosting_versions v WHERE v.card_id=${cardId} AND v.submission_id IS NOT NULL
  ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1
)`;
const CURRENT_SUBMISSION = `g.version_id=${latestSubmittedVersion("g.card_id")}`;
const CURRENT_OR_PUBLISHED = `(${CURRENT_SUBMISSION} OR (
  EXISTS(SELECT 1 FROM cards c WHERE c.id=g.card_id AND c.approved_version_id=g.version_id)
  AND NOT EXISTS(SELECT 1 FROM hosting_versions nv JOIN review_submissions nr ON nr.id=nv.submission_id
    WHERE nv.card_id=g.card_id AND nv.version_id<>g.version_id AND nv.state='pending' AND nr.status='pending'
    AND nv.version_id=(SELECT vv.version_id FROM hosting_versions vv WHERE vv.card_id=g.card_id AND vv.submission_id IS NOT NULL
      ORDER BY vv.created_at DESC,vv.rowid DESC LIMIT 1))
))`;
const reviewable = () => `s.status IN ('pending','approved') AND v.state IN ('pending','approved')
  AND ${NOT_WITHDRAWING} AND ${NOT_DROPPED("s")}
  AND NOT EXISTS(SELECT 1 FROM review_holds h WHERE h.card_id=s.card_id)`;
const actorAllowed = (actor: string) => `(${flipReviewAgeAllowed("s",actor)}
  AND (s.manual_review_id IS NULL OR ${canSeeManualReview("s",actor)}))`;
const GAME_REVIEW_FIELDS = `CAST(g.card_id AS TEXT) AS cardId,g.version_id AS versionId,
  v.submission_id AS reviewId,g.engine,g.status,g.generation,g.created_at AS createdAt`;
// Keep the list and its actor-specific count on the same pending-review scope.
const GAME_QUEUE_FROM = `FROM card_game_reviews g
  CROSS JOIN hosting_versions v ON v.version_id=g.version_id
  CROSS JOIN review_submissions s ON s.id=v.submission_id
  CROSS JOIN cards c ON c.id=g.card_id`;
const gameQueueWhere = () => `WHERE g.status='pending' AND ${reviewable()} AND ${CURRENT_OR_PUBLISHED}
  AND ${actorAllowed("?1")}`;

export async function countGameReviews(db: D1Database, memberId: string) {
  return (await db.prepare(`SELECT COUNT(*) AS count ${GAME_QUEUE_FROM} ${gameQueueWhere()}`)
    .bind(memberId).first<number>("count")) ?? 0;
}

interface GameQueueRow extends CoverFlags {
  cardId: string;
  versionId: string;
  reviewId: string;
  engine: string;
  status: "pending";
  generation: string;
  createdAt: number;
  submission_status: "pending" | "approved";
  claimed_by: string | null;
  claimed_at: number | null;
  names: string;
  cover: string | null;
  zone: string;
  author_tags: string;
}

export async function publicGameReviewVersions(env: Env, cardIds: string[]) {
  const candidates = (await cardsByIds(env.DB, cardIds)).filter(card =>
    card.status === "approved" && card.approved_version_id && !card.board_hidden && !card.public_blocked);
  const rows = candidates.length
    ? await filterPublicRows(env, candidates, "list").then(result => result.rows).catch(() => [])
    : [];
  return new Map(rows.map(card => [String(card.id), card.approved_version_id]));
}

export async function queueGameReviews(env: Env, memberId: string, limit: number, lang: string, now: number) {
  const { results } = await env.DB.prepare(`SELECT ${GAME_REVIEW_FIELDS},
    s.status AS submission_status,s.claimed_by,s.claimed_at,g.author_tags,
    COALESCE(json_extract(v.public_role,'$.names'),c.names) AS names,
    COALESCE(NULLIF(json_extract(v.public_role,'$.backgroundUrl'),''),json_extract(v.public_role,'$.avatarUrl'),c.background_url) AS cover,
    COALESCE(json_extract(v.public_role,'$.zone'),c.zone) AS zone,
    cn.cover_author_sensitive,cn.cover_review_sensitive
    ${GAME_QUEUE_FROM} LEFT JOIN card_numbers cn ON cn.num=c.id
    ${gameQueueWhere()} ORDER BY g.created_at,g.version_id LIMIT ?2`).bind(memberId, limit).all<GameQueueRow>();
  const publicVersions = await publicGameReviewVersions(env, results.filter(row => row.submission_status === "approved").map(row => row.cardId));
  return results.map(row => {
    const { cardId, versionId, reviewId, engine, status, generation, createdAt, cover, zone } = row;
    const inReview = row.submission_status === "pending";
    const liveClaim = inReview && row.claimed_at !== null && row.claimed_at <= now && claimIsLive(row, now);
    return {
      cardId, versionId, reviewId, engine, status, generation, createdAt, cover, zone,
      name: pickLocale(JSON.parse(row.names) as Localized, lang),
      coverSensitive: effectiveCover(row, cover),
      gameTags: JSON.parse(row.author_tags) as number[],
      cardState: inReview ? "inReview" : publicVersions.get(cardId) === versionId ? "public" : "notPublic",
      claim: liveClaim ? row.claimed_by === memberId ? "mine" : "other" : "none",
    };
  });
}

export async function readGameReviews(db: D1Database, cardId: string, memberId: string, publicVersion: string | null, now: number) {
  const canRead = `((s.status='pending' AND s.claimed_by=?2 AND s.claimed_at>?3 AND s.claimed_at<=?4)
     OR (s.status='approved' AND g.version_id=?5))`;
  const result = await db.prepare(`SELECT ${GAME_REVIEW_FIELDS},
    CASE WHEN ${canRead} THEN 1 ELSE 0 END AS readable,
    CASE WHEN ${canRead} THEN g.promo_images END AS promoImages,
    CASE WHEN ${canRead} THEN g.author_tags END AS gameTags FROM card_game_reviews g
    JOIN hosting_versions v ON v.version_id=g.version_id
    JOIN review_submissions s ON s.id=v.submission_id
    JOIN cards c ON c.id=g.card_id WHERE g.card_id=?1
    AND ${actorAllowed("?2")} AND ${reviewable()}
    AND (${CURRENT_SUBMISSION} OR c.approved_version_id=g.version_id)
    ORDER BY g.created_at DESC LIMIT 2`).bind(cardId,memberId,now-CLAIM_TTL_MS,now,publicVersion)
    .all<{ readable: number; promoImages: string | null; gameTags: string | null } & Record<string, unknown>>();
  return result.results.map(({ readable, promoImages, gameTags, ...row }) => ({
    ...row,
    readable: readable === 1,
    ...(promoImages ? { promoImages: JSON.parse(promoImages) } : {}),
    ...(gameTags ? { gameTags: JSON.parse(gameTags) } : {}),
  }));
}

export async function readOwnGameReview(db: D1Database, provider: ProviderId, roleId: string, authorNumId: number) {
  // An ordinary rejection can end pending work. It preserves the game's verdict for that version.
  return db.prepare(`SELECT COALESCE(g.status,'none') AS status,
    CASE WHEN g.status<>'none' THEN g.version_id END AS versionId,
    a.reason AS reason
    FROM cards c
    LEFT JOIN hosting_versions v ON v.version_id=${latestSubmittedVersion("c.id")} AND v.state IN ('pending','approved','rejected')
    LEFT JOIN review_submissions s ON s.id=v.submission_id AND s.status IN ('pending','approved','rejected')
    LEFT JOIN card_game_reviews g ON g.version_id=v.version_id AND g.card_id=c.id AND s.id IS NOT NULL
      AND (g.status<>'pending' OR (v.state<>'rejected' AND s.status<>'rejected'))
    LEFT JOIN audit_log a ON g.status='denied' AND a.subject_kind='game_review'
      AND a.subject_id=g.version_id AND a.operation_id=g.generation AND a.action='denied'
    WHERE c.provider=? AND c.source_role_id=? AND c.author_num_id=? AND ${NOT_REVIEWER_DELETED("c.id")}`)
    .bind(provider, roleId, authorNumId)
    .first<{ status: "none" | "pending" | "confirmed" | "denied"; versionId: string | null; reason: string | null }>();
}

export async function publishedPromoImages(db: D1Database, cardId: number, versionId: string | null) {
  if (!versionId) return [];
  const images = await db.prepare(`SELECT promo_images FROM card_game_reviews
    WHERE version_id=? AND card_id=? AND status='confirmed'`).bind(versionId, cardId).first<string>("promo_images");
  return images ? JSON.parse(images) as string[] : [];
}

export async function pendingGamePromoImages(db: D1Database, cardId: number) {
  return db.prepare(`SELECT v.member_id,r.promo_images FROM hosting_versions v
    JOIN card_game_reviews r ON r.version_id=v.version_id JOIN review_submissions s ON s.id=v.submission_id
    WHERE v.card_id=? AND v.submission_id IS NOT NULL AND r.status IN ('pending','confirmed')
      AND v.state IN ('pending','approved') AND s.status IN ('pending','approved')
      AND (v.state='pending' OR r.status='pending') AND json_array_length(r.promo_images)>0
      AND v.version_id=(SELECT n.version_id FROM hosting_versions n WHERE n.card_id=v.card_id AND n.submission_id IS NOT NULL
        ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)`).bind(cardId).first<{ member_id: string; promo_images: string }>();
}

export async function decideGameReview(db: D1Database, input: {
  cardId: string; versionId: string; generation: string; decision: "confirmed" | "denied";
  reason: string; memberId: string; now: number;
}) {
  const { cardId, versionId, generation, decision, reason, memberId, now } = input;
  const ageAllowed = await db.prepare(`SELECT ${flipReviewAgeAllowed("s","?2")} AS allowed
    FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id WHERE v.version_id=?1 AND v.card_id=?3`)
    .bind(versionId,memberId,cardId).first<number>("allowed");
  if (ageAllowed === 0) throw new HttpError(403,"age_verification_required");
  const next = crypto.randomUUID();
  const [updated] = await db.batch([
    db.prepare(`UPDATE card_game_reviews AS g SET status=?1,generation=?2 WHERE g.card_id=?3 AND g.version_id=?4 AND g.generation=?5
      AND EXISTS(SELECT 1 FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
        WHERE v.version_id=g.version_id AND ${actorAllowed("?6")} AND ${reviewable()}
        AND (s.status='approved' OR (s.claimed_by=?6 AND s.claimed_at>?7 AND s.claimed_at<=?8)))
      AND ((g.status IN ('pending','denied','confirmed') AND ${CURRENT_OR_PUBLISHED})
      OR (?1='denied' AND g.status='confirmed' AND EXISTS(SELECT 1 FROM cards c WHERE c.id=g.card_id AND c.approved_version_id=g.version_id)))`)
      .bind(decision, next, cardId, versionId, generation, memberId, now-CLAIM_TTL_MS, now),
    auditStmtIfChanged(db, { subjectKind: "game_review", subjectId: versionId, action: decision, actorMemberId: memberId,
      actorKind: "human", reason, after: { decision }, operationId: next, now }),
  ]);
  if (!updated!.meta.changes) throw new HttpError(409, "game_review_generation_changed");
  return { status: decision, generation: next };
}
