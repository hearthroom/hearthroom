import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { liveReviewDuplicateQuery } from '../src/review-duplicate-query';

it('looks up shared fingerprints without probing every published card', async () => {
  const db = env.DB;
  const corpus = 'WITH RECURSIVE corpus(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM corpus WHERE n < 3000)';
  await db.batch([
    db.prepare(`${corpus} INSERT INTO review_submissions
      (id, card_id, provider, source_role_id, kind, status, submitted_at)
      SELECT 'source-' || n, 100000 + n, 'arkolink', 'role-' || n, 'first', 'approved', 1 FROM corpus`),
    db.prepare(`${corpus} INSERT INTO cards
      (id, provider, source_role_id, author_num_id, registered_at, last_synced_at, approved_version_id)
      SELECT 100000 + n, 'arkolink', 'role-' || n, n, 1, 1, 'version-' || n FROM corpus`),
    db.prepare(`${corpus} INSERT INTO hosting_versions
      (version_id, work_id, member_id, operation_id, source_role_id, provider, card_id, submission_id, state, created_at, published_at)
      SELECT 'version-' || n, 'work-' || n, 'author-' || n, 'op-' || n, 'role-' || n, 'arkolink',
        100000 + n, 'source-' || n, 'approved', 1, 1 FROM corpus`),
    db.prepare(`${corpus} INSERT INTO originality_texts
      (id, submission_id, card_id, member_id, algorithm, unit_count, created_at)
      SELECT n, 'source-' || n, 100000 + n, 'author-' || n, 'wn1', 1000, 1 FROM corpus`),
    db.prepare(`${corpus} INSERT INTO originality_prints(hash, text_id) SELECT 100000 + n, n FROM corpus`),
    db.prepare(`INSERT INTO review_submissions (id, card_id, provider, source_role_id, kind, status, submitted_at)
      VALUES ('target', 200001, 'arkolink', 'target-role', 'first', 'pending', 2)`),
    db.prepare(`INSERT INTO originality_texts (id, submission_id, card_id, member_id, algorithm, unit_count, created_at)
      VALUES (3001, 'target', 200001, 'target-author', 'wn1', 1000, 2)`),
    db.prepare(`${corpus} INSERT INTO originality_prints(hash, text_id)
      SELECT n, 3001 FROM corpus WHERE n <= 1000 UNION ALL
      SELECT n, 1 FROM corpus WHERE n <= 500 UNION ALL
      SELECT n, 2 FROM corpus WHERE n <= 499`),
  ]);

  const rowsRead = [];
  for (const evidence of [true, false]) {
    const sql = liveReviewDuplicateQuery(evidence);
    const result = await db.prepare(evidence ? `${sql} LIMIT 3` : `SELECT EXISTS (${sql}) AS blocked`)
      .bind('target').all();
    expect(result.results).toEqual(evidence
      ? [{ submission_id: 'target', card_id: '100001', published_at: 1, total: 1000, shared: 500, source_count: 1 }]
      : [{ blocked: 1 }]);
    rowsRead.push(result.meta.rows_read);
  }
  expect(Math.max(...rowsRead), `查重證據 ${rowsRead[0]} 列、核准交易守衛 ${rowsRead[1]} 列`).toBeLessThan(30_000);
});
