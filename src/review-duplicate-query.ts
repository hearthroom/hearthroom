export const ALGORITHM = "wn1";

// Apply the threshold to a single version's overlap, before rounding.
// Keep the fingerprint lookups outermost. Starting with approved submissions
// makes SQLite retry every target hash for every published source.
export function reviewDuplicateQuery(candidatesSql: string, publicationPredicate: string, evidence = true): string {
  return `WITH candidates AS (${candidatesSql}),
    targets AS MATERIALIZED (
      SELECT candidate.*, t.id AS text_id, t.member_id,
        (SELECT COUNT(*) FROM originality_prints WHERE text_id=t.id) AS total
      FROM candidates candidate JOIN originality_texts t
        ON t.submission_id=candidate.submission_id AND t.algorithm='${ALGORITHM}'
    )
    SELECT ${evidence ? `target.submission_id, source.card_id, published.published_at, target.total, COUNT(*) AS shared,
      COUNT(*) OVER (PARTITION BY target.submission_id) AS source_count` : "1"}
    FROM targets target
    CROSS JOIN originality_prints candidate_print ON candidate_print.text_id=target.text_id
    CROSS JOIN originality_prints source_print ON source_print.hash=candidate_print.hash
    CROSS JOIN originality_texts source ON source.id=source_print.text_id
      AND source.algorithm='${ALGORITHM}' AND source.member_id<>target.member_id AND source.card_id<>CAST(target.card_id AS TEXT)
      AND source.created_at<target.submitted_at
    CROSS JOIN review_submissions earlier ON earlier.id=source.submission_id
    CROSS JOIN hosting_versions published ON published.submission_id=source.submission_id
    WHERE ${publicationPredicate}
    GROUP BY target.submission_id, source.id
    HAVING COUNT(*) * 2 >= target.total
    ${evidence ? "ORDER BY target.submission_id, shared DESC, CAST(source.card_id AS INTEGER), source.id" : ""}`;
}

export const liveReviewDuplicateQuery = (evidence: boolean) => reviewDuplicateQuery(
  'SELECT id AS submission_id, card_id, submitted_at FROM review_submissions WHERE id=?1',
  `earlier.status='approved' AND published.state='approved'
    AND EXISTS (SELECT 1 FROM cards live
      WHERE live.id=CAST(source.card_id AS INTEGER) AND live.status='approved'
        AND live.public_blocked=0 AND live.approved_version_id=published.version_id)`,
  evidence,
);
