export async function useGameRateLimit(db: D1Database, operation: string, subject: string, bucket: number, limit: number) {
  const result = await db.prepare(`INSERT INTO game_action_limits(operation,subject,bucket,count) VALUES(?1,?2,?3,1)
    ON CONFLICT(operation,subject) DO UPDATE SET bucket=excluded.bucket,
      count=CASE WHEN game_action_limits.bucket=excluded.bucket THEN game_action_limits.count+1 ELSE 1 END
    WHERE game_action_limits.bucket<excluded.bucket OR (game_action_limits.bucket=excluded.bucket AND game_action_limits.count<?4)`)
    .bind(operation, subject, bucket, limit).run();
  return result.meta.changes === 1;
}
