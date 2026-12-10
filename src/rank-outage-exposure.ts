import type { RankWindow } from '../shared/rank-honors';
import { RANK_DURATION, type RankOutage } from './rank-settlement';

export type RankOutageExposure = RankOutage & { startedAt: number | null; maxAdjustment: number };

export const rankOutageExposureKey = (id: string) => `${id}_rank_outage_exposure_started`;

export function rankOutageCandidateBounds(board: RankWindow, outages: readonly RankOutageExposure[]) {
  const earliest = Math.min(...outages.map(outage => outage.start))
    - RANK_DURATION[board] - outages.reduce((total, outage) => total + outage.duration, 0);
  const latest = Math.max(...outages.map(outage => outage.end));
  return { earliest, latest };
}

/** The D1 expression runs against a row from cards c, oldest incident first. */
export function rankOutageExpiry(board: RankWindow, outages: readonly RankOutageExposure[]) {
  const duration = RANK_DURATION[board];
  const { earliest, latest } = rankOutageCandidateBounds(board, outages);
  const scoring = "(w.published_at<n.ended AND w.score_end>n.started)";
  const ordinary = "(c.registered_at<n.ended AND c.registered_at+n.board_duration+n.adjustment>n.started AND (n.legacy=0 OR n.adjustment>0))";
  const alreadyRestored = "(w.exposure_start<n.ended AND w.exposure_end>n.started)";
  const publicActive = `(${ordinary} OR ${alreadyRestored})`;
  const canRestore = `(n.restored IS NOT NULL AND (${scoring} OR ${publicActive}))`;
  const sql = `CASE WHEN (
    c.id IN (SELECT card_id FROM rank_publications WHERE published_at>? AND published_at<?)
    OR (c.registered_at>? AND c.registered_at<?)
    OR (c.registered_at<? AND c.id IN (
      SELECT compensated.id FROM moderation_compensation mc
      CROSS JOIN cards compensated ON compensated.provider=mc.provider AND compensated.source_role_id=mc.source_role_id
      WHERE mc.board=?
    ))
  ) THEN (
    WITH RECURSIVE
    incidents AS MATERIALIZED (
      SELECT CAST(j.key AS INTEGER) AS i,
        json_extract(j.value,'$.start') AS started, json_extract(j.value,'$.end') AS ended,
        json_extract(j.value,'$.duration') AS extra, json_extract(j.value,'$.startedAt') AS restored,
        json_extract(j.value,'$.legacyScoreOnly') AS legacy, ? AS board_duration,
        COALESCE((SELECT SUM(mc.milliseconds) FROM moderation_compensation mc
          JOIN moderation_events ev ON ev.id=mc.event_id
          WHERE mc.provider=c.provider AND mc.source_role_id=c.source_role_id AND mc.board=?
            AND ev.created_at<json_extract(j.value,'$.end')),0) AS adjustment
      FROM json_each(?) j
    ),
    windows(i, published_at, score_end, exposure_end, exposure_start) AS (
      SELECT -1, p.published_at, p.published_at+?, NULL, NULL
      FROM (SELECT 1) seed LEFT JOIN rank_publications p ON p.card_id=c.id
      UNION ALL
      SELECT n.i, w.published_at,
        CASE WHEN ${scoring} OR (n.legacy=0 AND ${publicActive})
          THEN w.score_end+n.extra ELSE w.score_end END,
        CASE WHEN ${canRestore}
          THEN MAX(MIN(c.registered_at,n.ended)+n.board_duration+n.adjustment, COALESCE(w.exposure_end,0),n.restored)+n.extra
          ELSE w.exposure_end END,
        CASE WHEN ${canRestore}
          THEN CASE WHEN n.restored<=w.exposure_end THEN MIN(w.exposure_start,n.restored) ELSE n.restored END
          ELSE w.exposure_start END
      FROM windows w JOIN incidents n ON n.i=w.i+1
    )
    SELECT exposure_end FROM windows ORDER BY i DESC LIMIT 1
  ) END`;
  return {sql, binds: [earliest, latest, earliest, latest, latest, board, duration, board, JSON.stringify(outages), duration]};
}

/** Cap a verified page and its fallback at the first compensated card's expiry. */
export async function nextRankOutageExpiry(db: D1Database, ids: string[], board: RankWindow, outages: readonly RankOutageExposure[], now: number) {
  if (!ids.length) return null;
  const {sql, binds} = rankOutageExpiry(board, outages);
  return db.prepare(`SELECT MIN(expires_at) AS next_expiry FROM (
    SELECT ${sql} AS expires_at FROM cards c WHERE c.id IN (SELECT value FROM json_each(?))
  ) WHERE expires_at>?`).bind(...binds, JSON.stringify(ids), now).first<number>("next_expiry");
}
