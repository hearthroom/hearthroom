import { pathToFileURL } from "node:url";

const reportKind = "IIF(c.post_id IS NOT NULL,'post',IIF(c.workshop_id IS NOT NULL,'workshop','card'))";
const visibleTarget = `c.status = 'visible'
  AND EXISTS (SELECT 1 FROM members m WHERE m.id = c.member_id)
  AND (
  EXISTS (SELECT 1 FROM blog_posts p WHERE p.id = c.post_id)
  OR EXISTS (SELECT 1 FROM cards k WHERE k.id = c.card_id)
  OR EXISTS (SELECT 1 FROM workshops w WHERE w.id = c.workshop_id)
)`;
const openReport = `EXISTS (
  SELECT 1 FROM comment_reports r
  WHERE r.target_kind = ${reportKind} AND r.comment_id = c.id AND r.resolved_at IS NULL
)`;
const operationPrefix = "legacy-comment-hold-release:";

// The cutoff must precede the first possible traffic served by the new rule.
// Both Worker versions use recent_removal on the wire.
export function legacyCommentHoldSQL(cutoverMs: number, mode: "count" | "apply"): string[] {
  if (!Number.isSafeInteger(cutoverMs) || cutoverMs <= 0) {
    throw new Error("Expected a positive UTC cutover timestamp in milliseconds");
  }
  const eligible = `WITH eligible AS (
    SELECT c.id FROM comments c
    WHERE ${visibleTarget} AND c.deleted_at IS NULL AND c.hold_reason = 'recent_removal'
      AND EXISTS (
        SELECT 1 FROM audit_log a
        WHERE a.subject_kind = 'comment' AND a.subject_id = c.id
          AND a.actor_kind = 'system' AND a.action = 'flag' AND a.reason = 'recent_removal'
          AND a.operation_id = 'hold:' || c.id AND a.created_at < ${cutoverMs}
      )
      AND NOT ${openReport}
      AND NOT EXISTS (
        SELECT 1 FROM audit_log a
        WHERE a.subject_kind = 'comment' AND a.subject_id = c.id AND a.actor_kind = 'ai' AND a.action = 'flag'
      )
  )`;
  if (mode === "count") return [`${eligible}
    SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS observed_ms,
      (SELECT COUNT(*) FROM comments c WHERE ${visibleTarget} AND c.hold_reason IS NOT NULL) AS held,
      (SELECT COUNT(*) FROM comments c WHERE ${visibleTarget} AND c.hold_reason IS NULL AND ${openReport}) AS reported_only,
      (SELECT COUNT(*) FROM eligible) AS eligible,
      (SELECT COUNT(*) FROM audit_log WHERE id GLOB '${operationPrefix}*') AS released_audits`];
  if (mode !== "apply") throw new Error("Expected count or apply");

  // Execute these statements together as one D1 file import. Deterministic
  // audit IDs make retries safe even when the client lost the response.
  return [
    `${eligible}
     INSERT OR IGNORE INTO audit_log
       (id, subject_kind, subject_id, actor_member_id, actor_kind, action, reason, before_json, after_json, operation_id, created_at)
     SELECT '${operationPrefix}' || id, 'comment', id, NULL, 'system', 'release', 'legacy_account_rule',
       json_object('status','visible','holdReason','recent_removal'),
       json_object('status','visible','holdReason',NULL), '${operationPrefix}' || id,
       CAST(unixepoch('subsec') * 1000 AS INTEGER)
     FROM eligible`,
    `${eligible}
     UPDATE comments SET hold_reason = NULL
     WHERE id IN (SELECT id FROM eligible)
       AND EXISTS (SELECT 1 FROM audit_log a WHERE a.id = '${operationPrefix}' || comments.id)`,
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, cutover, ...extra] = process.argv.slice(2);
  if ((mode !== "count" && mode !== "apply") || !/^\d{13}$/.test(cutover ?? "") || extra.length) {
    throw new Error("Usage: node deploy/release-legacy-comment-holds.mts <count|apply> <cutover_epoch_ms>");
  }
  process.stdout.write(legacyCommentHoldSQL(Number(cutover), mode).join(";\n") + ";\n");
}
