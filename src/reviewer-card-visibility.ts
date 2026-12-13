import type { ProviderId } from "./providers";
import { HttpError } from "./types";

export const NOT_REVIEWER_DELETED = (cardId: string) =>
  `NOT EXISTS (SELECT 1 FROM reviewer_card_deletions d WHERE d.card_id=${cardId} AND d.state<>'restored')`;

export async function reviewerHiddenSources(db: D1Database, provider: ProviderId, sources: string[]): Promise<Set<string>> {
  if (!sources.length) return new Set();
  const rows = await db.prepare(`SELECT source_role_id FROM reviewer_card_deletions
    WHERE provider=? AND source_role_id IN (SELECT value FROM json_each(?)) AND state<>'restored'`)
    .bind(provider, JSON.stringify(sources)).all<{ source_role_id: string }>();
  return new Set(rows.results.map(r => r.source_role_id));
}

export async function assertReviewerCardVisible(db: D1Database, provider: ProviderId, source: string): Promise<void> {
  if ((await reviewerHiddenSources(db, provider, [source])).has(source)) throw new HttpError(404, "card_not_found");
}
