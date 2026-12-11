import { auditColumns } from "./audit";
import { livePostSql } from "./blog";
import { listed } from "./cards";
import { commentKindSql, commentMuteUntil, conflictOnDuplicate, muteUpsertSql, mutedUntil } from "./comment-moderation";
import { commentRemovalOutbox } from "./reward-events";
import { HttpError } from "./types";

// A visible comment can outlive publication of its target. Scope both reads
// and the audit capture to the durable public projections in the transaction.
const PUBLIC_COMMENTS = `FROM comments c
  LEFT JOIN blog_posts p ON p.id = c.post_id
  LEFT JOIN cards k ON k.id = c.card_id
  LEFT JOIN workshops w ON w.id = c.workshop_id
  LEFT JOIN cards wk ON wk.id = w.card_id
  WHERE c.member_id = ?1 AND c.status = 'visible' AND c.deleted_at IS NULL
    AND CASE
      WHEN c.post_id IS NOT NULL THEN ${livePostSql("?3")}
      WHEN c.workshop_id IS NOT NULL THEN w.moderation_state = 'approved' AND w.version_no > 0
        AND w.owner_state = 'visible' AND ${listed(true, "wk")}
        AND (SELECT consent_version = 2 AND allow_new = 1 FROM workshop_policies
          WHERE card_id = wk.id ORDER BY updated_at DESC LIMIT 1)
      ELSE ${listed(true, "k")}
    END`;
const COUNTS = `SELECT COUNT(*) AS total, COUNT(c.root_id) AS replies,
    COUNT(DISTINCT CASE WHEN c.post_id IS NULL AND c.workshop_id IS NULL THEN c.card_id END) AS cards,
    COUNT(DISTINCT c.post_id) AS posts, COUNT(DISTINCT c.workshop_id) AS workshops,
    COALESCE(MAX(c.post_id IS NULL AND (k.rating IS 'R' OR w.rating IS 'R' OR wk.rating IS 'R')), 0)
      AND NOT EXISTS (SELECT 1 FROM members WHERE id = ?2 AND age_verified_at IS NOT NULL) AS restricted
  ${PUBLIC_COMMENTS}`;

type Counts = { total: number; replies: number; cards: number; posts: number; workshops: number; restricted: number };

export async function previewCommentBulkRemoval(db: D1Database, memberId: string, actorId: string, now: number) {
  const [{ restricted, ...counts }, mute] = await Promise.all([
    db.prepare(COUNTS).bind(memberId, actorId, now).first<Counts>().then(row => row!),
    mutedUntil(db, memberId, now),
  ]);
  if (restricted) throw new HttpError(403, "age_verification_required");
  return { ...counts, mutedUntil: mute };
}

type Input = { memberId: string; actorId: string; reason: string; days: 7 | 30 | null; operationId: string; now: number };
type Result = { removed: number; until: number | null };

/** 每則稽核保存這次交易選到的留言，供後續語句以現有 (actor_member_id, operation_id) 索引定位。 */
const TARGETS = `SELECT a.subject_id AS id FROM audit_log a
  WHERE a.actor_member_id = ?2 AND a.operation_id >= ?1 || ':' AND a.operation_id < ?1 || ';'`;
const metricForBatch = (db: D1Database, batchId: string, metric: string, amount: "1" | "json_extract(after_json, '$.removed')") =>
  db.prepare(`INSERT INTO ops_metrics(metric, operation, outcome, value)
    SELECT ?2, 'bulk_remove', 'success', ${amount} FROM audit_log WHERE id = ?1
    ON CONFLICT(metric, operation, outcome) DO UPDATE SET value = value + excluded.value`).bind(batchId, metric);

export async function removeMemberComments(db: D1Database, i: Input): Promise<Result> {
  const batchId = crypto.randomUUID();
  const until = commentMuteUntil(i.days, i.now);
  const receipt = db.prepare("SELECT subject_id, action, after_json FROM audit_log WHERE actor_member_id = ? AND operation_id = ?")
    .bind(i.actorId, i.operationId);
  const writes = [
    db.prepare(`INSERT INTO audit_log ${auditColumns}
      SELECT ?4, 'member', ?1, ?2, 'human', 'comment_bulk_remove', ?5,
        json_object('previousMute', (SELECT until FROM comment_mutes WHERE member_id = ?1),
          'wasMuted', EXISTS (SELECT 1 FROM comment_mutes WHERE member_id = ?1 AND (until IS NULL OR until > ?3))),
        json_object('removed', total, 'until', ?6, 'replies', replies, 'cards', cards, 'posts', posts, 'workshops', workshops),
        ?7, ?3
      FROM (${COUNTS}) WHERE total > 0 AND restricted = 0
      ON CONFLICT(actor_member_id, operation_id) DO NOTHING`)
      .bind(i.memberId, i.actorId, i.now, batchId, i.reason, until, i.operationId),
    db.prepare(`INSERT INTO audit_log ${auditColumns}
      SELECT lower(hex(randomblob(16))), 'comment', c.id, ?2, 'human', 'remove', ?4,
        json_object('status', c.status), json_object('status', 'removed', 'batchId', ?5), ?5 || ':' || c.id, ?3
      ${PUBLIC_COMMENTS} AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?5)`)
      .bind(i.memberId, i.actorId, i.now, i.reason, batchId),
    db.prepare(`INSERT INTO comment_mutes (member_id, until, reason, by_member_id, created_at)
      SELECT subject_id, json_extract(after_json, '$.until'), reason, actor_member_id, created_at FROM audit_log WHERE id = ?1
      ${muteUpsertSql}`).bind(batchId),
    db.prepare(`UPDATE comments SET status = 'removed', removal_source = 'system_batch', deleted_at = ?3,
      moderated_by = ?2, moderated_at = ?3, moderation_reason = ?4 WHERE id IN (${TARGETS})`)
      .bind(batchId, i.actorId, i.now, i.reason),
    db.prepare(`WITH replies AS MATERIALIZED (
      SELECT c.root_id, COUNT(*) AS n FROM (${TARGETS}) a CROSS JOIN comments c ON c.id = a.id
      WHERE c.root_id IS NOT NULL GROUP BY c.root_id
    )
    UPDATE comments AS root SET reply_count = MAX(0, root.reply_count - replies.n)
    FROM replies WHERE root.id = replies.root_id`).bind(batchId, i.actorId),
    db.prepare(`UPDATE comment_reports SET resolved_at = ?3, resolution = 'removed', resolved_by = ?2
      WHERE rowid IN (
        SELECT r.rowid FROM (${TARGETS}) a CROSS JOIN comments c ON c.id = a.id
        CROSS JOIN comment_reports r INDEXED BY comment_reports_open
          ON r.target_kind = ${commentKindSql} AND r.comment_id = c.id AND r.resolved_at IS NULL
      )`).bind(batchId, i.actorId, i.now),
    db.prepare(`INSERT INTO community_notifications (event_key, member_id, kind, path, created_at, extra, delivered)
      SELECT 'removed-bulk:' || id, subject_id, 'comment_removed', '/me/notifications', created_at,
        json_object('count', json_extract(after_json, '$.removed'), 'reason', reason), 1
      FROM audit_log WHERE id = ?1`).bind(batchId),
    commentRemovalOutbox(db, TARGETS, batchId, i.actorId, i.memberId, i.now),
    db.prepare(`INSERT INTO ops_metrics(metric, operation, outcome, value)
      SELECT 'reward_events', 'comment_removed', 'queued', changes() WHERE changes() > 0
      ON CONFLICT(metric, operation, outcome) DO UPDATE SET value = value + excluded.value`),
    metricForBatch(db, batchId, "comment_moderation", "1"),
    metricForBatch(db, batchId, "comment_bulk_removed", "json_extract(after_json, '$.removed')"),
  ];
  // An existing receipt wins over the current preview when a response was lost.
  const results = await conflictOnDuplicate(() => db.batch([...writes, receipt]));
  const prior = results.at(-1)?.results[0] as { subject_id: string; action: string; after_json: string } | undefined;
  if (prior) {
    if (prior.action !== "comment_bulk_remove" || prior.subject_id !== i.memberId) throw new HttpError(409, "moderation_conflict");
    const { removed, until } = JSON.parse(prior.after_json) as Result;
    return { removed, until };
  }
  await previewCommentBulkRemoval(db, i.memberId, i.actorId, i.now);
  throw new HttpError(409, "comment_bulk_empty");
}
