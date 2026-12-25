import { adultGameTagIds, gameTagById } from "../shared/game-tag-catalog";
import { RATINGS, type Rating } from "../shared/content-rating";
import { listed, type CardRow } from "./cards";
import { hasPlayed } from "./card-state";
import { useGameRateLimit } from "./game-rate-limit";
import { hostingKey } from "./hosting";
import type { Member } from "./members";
import { DEFAULT_PROVIDER, openApiBaseOf, parseProvider } from "./providers";
import { assertNormalMember } from "./test-accounts";
import { HttpError, type Env } from "./types";

const VOTE_LIMIT = 5;
const DISPLAY_LIMIT = 5;
const DISPLAY_THRESHOLD = 3;
const ADULT_IDS = JSON.stringify(adultGameTagIds);
const STATUS_CHECK_MS = 600_000;
export const STATUS_BATCH_LIMIT = 200;

export function parseGameTag(raw: string, adult: boolean) {
  const id = /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : -1;
  const tag = gameTagById.get(id);
  if (!tag || (!adult && tag.adult)) throw new HttpError(400, "invalid_game_tag");
  return id;
}

export async function gameVoteEligibility(env: Env, card: CardRow, memberId: string | null, bearer: string | null | undefined) {
  if (!memberId || !bearer) return { canVote: false, reason: "login", limit: VOTE_LIMIT } as const;
  const played = await hasPlayed(env, { ns: "live", cardId: Number(card.id), isAuthor: false }, memberId,
    card.approved_hosted_role_id || card.source_role_id, bearer, parseProvider(card.provider), Date.now());
  return played ? { canVote: true, limit: VOTE_LIMIT } as const : { canVote: false, reason: "played", limit: VOTE_LIMIT } as const;
}

const TAG_COUNTS = `author AS (
  SELECT CAST(j.value AS INTEGER) AS id,CAST(j.key AS INTEGER) AS author_order
  FROM card_game_reviews r, json_each(r.author_tags) j WHERE r.version_id=?2 AND r.card_id=?1 AND r.status='confirmed'
), votes AS (SELECT tag_id AS id,votes FROM card_game_tag_vote_totals WHERE card_id=?1)`;

export async function cardGameTagVotes(db: D1Database, card: CardRow, memberId: string | null, adult: boolean) {
  const rows = await db.prepare(`WITH ${TAG_COUNTS}, mine AS (
    SELECT tag_id AS id FROM card_game_tag_votes WHERE card_id=?1 AND member_id=?3
  ), included AS (SELECT id FROM author UNION SELECT id FROM votes WHERE votes>=?4 UNION SELECT id FROM mine)
  SELECT i.id,COALESCE(v.votes,0) AS votes,a.id IS NOT NULL AS author,m.id IS NOT NULL AS mine
  FROM included i LEFT JOIN author a USING(id) LEFT JOIN votes v USING(id) LEFT JOIN mine m USING(id)
  WHERE ?5 OR i.id NOT IN (SELECT value FROM json_each(?6))
  ORDER BY COALESCE(v.votes,0) DESC,a.author_order IS NULL,a.author_order,i.id`)
    .bind(card.id, card.approved_version_id, memberId, DISPLAY_THRESHOLD, adult ? 1 : 0, ADULT_IDS)
    .all<{ id: number; votes: number; author: number; mine: number }>();
  return rows.results.map(item => ({ ...item, author: !!item.author, mine: !!item.mine }));
}

function voteMetric(env: Env, operation: string, result: string) {
  if (env.ANALYTICS_ENABLED === "false") return;
  try { env.EVENTS?.writeDataPoint({ indexes: ["game_tag_vote"], blobs: ["game_tag_vote", operation, result], doubles: [1] }); }
  catch { /* Auxiliary telemetry. */ }
}

export async function saveGameVote(env: Env, card: CardRow, member: Member, bearer: string, rawTag: string, adult: boolean, remove: boolean) {
  const now = Date.now();
  const db = env.DB;
  const operation = remove ? "unvote" : "vote";
  try {
    const id = parseGameTag(rawTag, adult);
    await assertNormalMember(db, member.id);
    if (!await useGameRateLimit(db, "tag_vote", member.id, Math.floor(now / 60_000), 20)) throw new HttpError(429, "rate_limited");
    const gate = await gameVoteEligibility(env, card, member.id, bearer);
    if (!gate.canVote) throw new HttpError(403, "game_vote_not_played");
    if (remove) await db.prepare("DELETE FROM card_game_tag_votes WHERE card_id=? AND member_id=? AND tag_id=?").bind(card.id, member.id, id).run();
    else {
      const account = member.externalId;
      if (member.provider !== DEFAULT_PROVIDER || !Number.isSafeInteger(account) || account <= 0) throw new HttpError(403, "game_vote_account_inactive");
      const [, result] = await db.batch([
        db.prepare("INSERT OR IGNORE INTO game_voting_accounts(account_num_id,active,checked_at) VALUES(?,1,0)").bind(account),
        db.prepare(`INSERT OR IGNORE INTO card_game_tag_votes(card_id,member_id,account_num_id,tag_id,created_at)
        SELECT ?1,?2,?7,?3,?4 WHERE (SELECT COUNT(*) FROM card_game_tag_votes WHERE card_id=?1 AND member_id=?2)<?5
        AND EXISTS(SELECT 1 FROM game_voting_accounts WHERE account_num_id=?7 AND active=1)
        AND EXISTS(SELECT 1 FROM cards c WHERE c.id=?1 AND c.is_game=1 AND c.approved_version_id=?6
          AND c.status='approved' AND c.public_blocked=0 AND c.board_hidden=0)`)
          .bind(card.id, member.id, id, now, VOTE_LIMIT, card.approved_version_id, account),
      ]);
      if (!result!.meta.changes && !await db.prepare("SELECT 1 FROM game_voting_accounts WHERE account_num_id=? AND active=1").bind(account).first()) {
        throw new HttpError(403, "game_vote_account_inactive");
      }
      if (!result!.meta.changes && !await db.prepare("SELECT 1 FROM card_game_tag_votes WHERE card_id=? AND member_id=? AND tag_id=?")
        .bind(card.id, member.id, id).first()) {
        const version = await db.prepare("SELECT 1 FROM cards WHERE id=? AND approved_version_id=? AND is_game=1 AND status='approved' AND public_blocked=0 AND board_hidden=0")
          .bind(card.id, card.approved_version_id).first();
        if (!version) throw new HttpError(404, "card_not_found");
        throw new HttpError(409, "game_vote_limit");
      }
    }
    voteMetric(env, operation, "ok");
    return { gameTagVotes: await cardGameTagVotes(db, card, member.id, adult), gameVote: gate };
  } catch (error) {
    const code = error instanceof HttpError ? ({ game_vote_not_played: "not_played", game_vote_limit: "limit",
      rate_limited: "rate_limited", invalid_game_tag: "invalid" } as Record<string, string>)[error.message] : undefined;
    voteMetric(env, operation, code ?? "error");
    throw error;
  }
}

export async function refreshGameVoterStatuses(env: Env, now: number) {
  const due = await env.DB.prepare(`SELECT account_num_id FROM game_voting_accounts a WHERE checked_at<=?
    AND EXISTS(SELECT 1 FROM card_game_tag_votes v WHERE v.account_num_id=a.account_num_id)
    ORDER BY checked_at,account_num_id LIMIT ?`).bind(now-STATUS_CHECK_MS, STATUS_BATCH_LIMIT).all<{ account_num_id: number }>();
  const accountNumIds = due.results.map(row => row.account_num_id);
  if (!accountNumIds.length) return 0;
  const items = await accountStatuses(env, accountNumIds);
  // One provider response updates the full batch. A stale response cannot overwrite
  // a fresher check from another scheduled instance.
  await env.DB.prepare(`UPDATE game_voting_accounts SET active=json_extract(result.value,'$.active'),checked_at=?1
    FROM json_each(?2) AS result WHERE account_num_id=json_extract(result.value,'$.accountNumId') AND checked_at<?1`)
    .bind(now, JSON.stringify(items)).run();
  return accountNumIds.length;
}

/** Asks the default Provider which accounts are active (at most STATUS_BATCH_LIMIT). Throws unless the whole answer is usable. */
export async function accountStatuses(env: Env, accountNumIds: number[]): Promise<{ accountNumId: number; active: boolean }[]> {
  const key = hostingKey(env, DEFAULT_PROVIDER);
  if (!key) throw new HttpError(503, "game_voter_status_unavailable");
  const response = await fetch(`${openApiBaseOf(env, DEFAULT_PROVIDER)}/open/v1/hosting/account-status/batch`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Hosting-Key": key }, body: JSON.stringify({ accountNumIds }),
    redirect: "manual", signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new HttpError(503, "game_voter_status_unavailable"); });
  if (!response.ok) { await response.body?.cancel(); throw new HttpError(503, "game_voter_status_unavailable"); }
  const data = await response.json<{ items?: { accountNumId: number; active: boolean }[] }>().catch(() => null);
  if (!Array.isArray(data?.items) || data.items.length !== accountNumIds.length ||
      !data.items.every((item, index) => item?.accountNumId === accountNumIds[index] && typeof item.active === "boolean")) {
    throw new HttpError(503, "game_voter_status_unavailable");
  }
  return data.items;
}

const VOTERS_CHECKED = (cardId: string, cutoff: string) => `NOT EXISTS(SELECT 1 FROM card_game_tag_votes v
  CROSS JOIN game_voting_accounts a ON a.account_num_id=v.account_num_id WHERE v.card_id=${cardId} AND a.checked_at<${cutoff})`;
const SAME_JOB = (queuedAt: string) => `EXISTS(SELECT 1 FROM card_game_tags_dirty WHERE card_id=?1 AND queued_at=${queuedAt})`;

export async function refreshGameTagFilters(db: D1Database, now: number) {
  const recent = now - STATUS_CHECK_MS;
  // Once a large backlog spans the regular window, keep the original queue time
  // as the proof threshold so earlier verified batches cannot expire mid-cycle.
  const selected = await db.prepare(`SELECT d.card_id,c.approved_version_id,d.queued_at FROM card_game_tags_dirty d CROSS JOIN cards c ON c.id=d.card_id
    WHERE ${VOTERS_CHECKED("d.card_id", "MIN(d.queued_at,?)")} ORDER BY d.queued_at,d.card_id LIMIT 100`)
    .bind(recent).all<{ card_id: number; approved_version_id: string | null; queued_at: number }>();
  if (!selected.results.length) return 0;
  for (let start = 0; start < selected.results.length; start += 20) {
    const batch = selected.results.slice(start, start + 20);
    await db.batch([...batch.flatMap(({ card_id, approved_version_id, queued_at }) => {
      const cutoff = Math.min(queued_at, recent);
      return [
      db.prepare(`DELETE FROM card_game_tag_filters WHERE card_id=?1 AND EXISTS(SELECT 1 FROM cards WHERE id=?1 AND approved_version_id IS ?2)
        AND ${SAME_JOB("?4")} AND ${VOTERS_CHECKED("?1", "?3")}`).bind(card_id, approved_version_id, cutoff, queued_at),
      db.prepare(`INSERT INTO card_game_tag_filters(card_id,tag_id,adult_view,version_id,display_order)
        WITH ${TAG_COUNTS}, tags AS (SELECT id FROM author UNION SELECT id FROM votes WHERE votes>=?3),
        ranked AS (SELECT tags.id,views.adult_view,a.author_order,
          ROW_NUMBER() OVER(PARTITION BY views.adult_view ORDER BY COALESCE(v.votes,0) DESC,a.author_order IS NULL,a.author_order,tags.id) AS position
          FROM tags LEFT JOIN author a USING(id) LEFT JOIN votes v USING(id)
          CROSS JOIN (SELECT 0 AS adult_view UNION ALL SELECT 1) views
          WHERE views.adult_view OR tags.id NOT IN(SELECT value FROM json_each(?4)))
        SELECT c.id,r.id,r.adult_view,c.approved_version_id,CASE WHEN r.position<=?5 THEN r.position END
        FROM ranked r JOIN cards c ON c.id=?1 AND c.approved_version_id=?2 AND c.is_game=1
        WHERE (r.author_order IS NOT NULL OR r.position<=?5) AND ${SAME_JOB("?7")} AND ${VOTERS_CHECKED("?1", "?6")}
        ON CONFLICT(card_id,adult_view,tag_id) DO UPDATE SET version_id=excluded.version_id,display_order=excluded.display_order`)
        .bind(card_id, approved_version_id, DISPLAY_THRESHOLD, ADULT_IDS, DISPLAY_LIMIT, cutoff, queued_at),
      db.prepare(`DELETE FROM card_game_tags_dirty WHERE card_id=?1 AND queued_at=?4 AND EXISTS(SELECT 1 FROM cards WHERE id=?1 AND approved_version_id IS ?2)
        AND ${VOTERS_CHECKED("?1", "?3")}`).bind(card_id, approved_version_id, cutoff, queued_at),
      ];
    }), db.prepare("UPDATE game_tag_projection_clock SET revision=revision+1 WHERE id=1")]);
  }
  return selected.results.length;
}

export async function boardGameTags(db: D1Database, cards: readonly CardRow[], adult: boolean) {
  if (!cards.length) return new Map<string, number[]>();
  const ids = cards.map(card => [card.id, card.approved_version_id]);
  const rows = await db.prepare(`SELECT CAST(t.card_id AS TEXT) AS card,t.tag_id FROM json_each(?) AS pair
    CROSS JOIN card_game_tag_filters t ON t.card_id=json_extract(pair.value,'$[0]') AND t.version_id=json_extract(pair.value,'$[1]')
    WHERE t.adult_view=? AND t.display_order IS NOT NULL ORDER BY t.card_id,t.display_order`)
    .bind(JSON.stringify(ids), adult ? 1 : 0).all<{ card: string; tag_id: number }>();
  const result = new Map<string, number[]>();
  for (const row of rows.results) {
    if (!result.has(row.card)) result.set(row.card, []);
    result.get(row.card)!.push(row.tag_id);
  }
  return result;
}

export async function gameTagCounts(db: D1Database, adult: boolean, rating: Rating | undefined, excludedIds: readonly number[]) {
  const allowed = rating ? RATINGS.slice(0, RATINGS.indexOf(rating) + 1) : RATINGS;
  const counts = await db.prepare(`WITH visible AS MATERIALIZED (SELECT c.id,c.approved_version_id FROM cards c
    WHERE c.is_game=1 AND c.provider='${DEFAULT_PROVIDER}' AND ${listed(adult)}
      AND (c.rating IS NULL OR c.rating IN (SELECT value FROM json_each(?2)))
      AND c.id NOT IN (SELECT value FROM json_each(?3)))
    SELECT f.tag_id AS id,COUNT(*) AS count FROM visible c CROSS JOIN card_game_tag_filters f
      ON f.card_id=c.id AND f.version_id=c.approved_version_id AND f.adult_view=?1 GROUP BY f.tag_id`)
    .bind(adult ? 1 : 0, JSON.stringify(allowed), JSON.stringify(excludedIds)).all<{ id: number; count: number }>();
  return Object.fromEntries(counts.results.map(row => [row.id, row.count]));
}
