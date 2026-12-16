import type { GameRoleProjection } from "./game-contract";
import type { ProviderId } from "./providers";
import { NOT_REVIEWER_DELETED } from "./reviewer-card-visibility";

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
