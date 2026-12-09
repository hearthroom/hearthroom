import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER } from "./providers";
import type { Env } from "./types";
import { upstream, type HeatBatch } from "./upstream";

/** Matches the dedicated Worker trigger in wrangler.toml. */
export const HEAT_CRON = "52 * * * *";
export const HEAT_BATCH = 200;
// Reserve five calls for maintenance, lease, selection and metrics.
const SYNC_CALLS = 45;
const HEAT_CALLS = SYNC_CALLS - 1;
const LEASE_MS = 120_000;
const FETCH_TIMEOUT_MS = 8_000;
const CHECKPOINT_BUFFER_MS = 7_000;

type Cursor = { last_id: number; high_water: number; started_at: number; scanned: number; failed_batches: number };
type HeatSyncResult = {
  batches: number;
  failed: number;
  updated: number;
  talk_updated: number;
  scanned: number;
  ms: number;
  busy: boolean;
  cycle?: { scanned: number; failed: number; ms: number };
};

/** Refresh one bounded slice of the approved catalog across scheduled invocations. */
export async function syncHeat(env: Env, batchSize = HEAT_BATCH): Promise<HeatSyncResult> {
  const started = Date.now();
  const lease = crypto.randomUUID();
  const expires = started + LEASE_MS;
  const cursor = await env.DB.prepare(`UPDATE card_heat_sync_cursor
    SET lease=?,lease_until=?,
        high_water=CASE WHEN started_at=0 THEN coalesce((SELECT max(id) FROM cards),0) ELSE high_water END,
        started_at=CASE WHEN started_at=0 THEN ? ELSE started_at END
    WHERE singleton=1 AND lease_until<=?
    RETURNING last_id,high_water,started_at,scanned,failed_batches`).bind(lease, expires, started, started).first<Cursor>();
  if (!cursor) {
    return { batches: 0, failed: 0, updated: 0, talk_updated: 0, scanned: 0, ms: Date.now() - started, busy: true };
  }

  let saved = false;
  try {
    const capacity = HEAT_CALLS * batchSize;
    const rows = (await env.DB.prepare(`SELECT id, approved_hosted_role_id AS hosted FROM cards NOT INDEXED
      WHERE id>? AND id<=? AND provider=? AND status='approved' AND approved_hosted_role_id IS NOT NULL
      ORDER BY id LIMIT ?`).bind(cursor.last_id, cursor.high_water, DEFAULT_PROVIDER, capacity + 1).all<{ id: number; hosted: string }>()).results;
    const writes: { set: string; condition: string; payload: string; updatesTalk: boolean }[] = [];
    const fence = "EXISTS(SELECT 1 FROM card_heat_sync_cursor WHERE singleton=1 AND lease=? AND lease_until>?)";
    const heat = "coalesce(json_extract(j.value,'$.heat'),cards.heat)";
    const talk = "coalesce(json_extract(j.value,'$.talkNum'),cards.talk_num)";
    // Keep the primary-key lookups and approval/binding guards for each write.
    const from = `FROM json_each(?) j WHERE cards.id=CAST(j.key AS INTEGER) AND cards.provider=? AND cards.status='approved'
      AND cards.approved_hosted_role_id=json_extract(j.value,'$.hosted') AND ${fence}`;
    let batches = 0;
    let failed = 0;
    let scanned = 0;
    let lastID = cursor.last_id;
    const deadline = expires - CHECKPOINT_BUFFER_MS - FETCH_TIMEOUT_MS;
    const pending = Math.min(rows.length, capacity);

    // As on the hourly job, spend spare calls on smaller D1 transactions.
    const calls = Math.ceil(pending / batchSize);
    const batchesPerWrite = Math.max(1, Math.ceil(calls / (SYNC_CALLS - calls)));
    let updated = 0;
    let talk_updated = 0;
    const flush = async (last: boolean) => {
      const checkedAt = Date.now();
      const complete = scanned === rows.length;
      // Advance only with the matching card writes. Keep the same lease
      // between groups so a failed commit can resume at its first card.
      const checkpoint = env.DB.prepare(`UPDATE card_heat_sync_cursor
        SET last_id=?,high_water=?,started_at=?,scanned=?,failed_batches=?,lease=?,lease_until=?
        WHERE singleton=1 AND lease=? AND lease_until>?`)
        .bind(complete ? 0 : lastID, complete ? 0 : cursor.high_water, complete ? 0 : cursor.started_at,
          complete ? 0 : cursor.scanned + scanned, complete ? 0 : cursor.failed_batches + failed,
          last ? "" : lease, last ? 0 : expires, lease, checkedAt);
      const updates = writes.map(({ set, condition, payload }) =>
        env.DB.prepare(`UPDATE cards NOT INDEXED SET ${set} ${from} AND ${condition}`).bind(payload, DEFAULT_PROVIDER, lease, checkedAt));
      const results = await env.DB.batch([...updates, checkpoint]);
      if (!results.pop()?.meta.changes) throw new Error("heat sync lease expired");
      saved = last;
      results.forEach((result, i) => {
        updated += result.meta.changes ?? 0;
        if (writes[i].updatesTalk) talk_updated += result.meta.changes ?? 0;
      });
      writes.length = 0;
    };

    for (let i = 0; i < pending && Date.now() < deadline; i += batchSize) {
      if (batches && batches % batchesPerWrite === 0) {
        await flush(false);
        if (Date.now() >= deadline) break;
      }
      const chunk = rows.slice(i, Math.min(i + batchSize, pending));
      batches++;
      scanned += chunk.length;
      lastID = chunk[chunk.length - 1].id;
      let stats: HeatBatch;
      try {
        stats = await upstream.fetchHeats(env, chunk.map((row) => row.hosted), DEFAULT_PROVIDER, AbortSignal.timeout(FETCH_TIMEOUT_MS));
      } catch {
        failed++;
        console.error("heat sync batch failed");
        continue;
      }
      const values = Object.fromEntries(chunk.map(({ id, hosted }) => [id, { hosted, heat: stats.heat[hosted], talkNum: stats.talkNum[hosted] }]));
      const payload = JSON.stringify(values);
      const hasHeat = chunk.some(({ hosted }) => stats.heat[hosted] !== undefined);
      const hasTalk = chunk.some(({ hosted }) => stats.talkNum[hosted] !== undefined);
      const add = (set: string, condition: string, updatesTalk: boolean) => {
        writes.push({ set, condition, payload, updatesTalk });
      };
      if (hasHeat && hasTalk) add(`heat=${heat},talk_num=${talk}`, `cards.heat<>${heat} AND cards.talk_num<>${talk}`, true);
      if (hasHeat) add(`heat=${heat}`, `cards.heat<>${heat}`, false);
      if (hasTalk) add(`talk_num=${talk}`, `cards.talk_num<>${talk}`, true);
    }

    await flush(true);
    const complete = scanned === rows.length;
    const sweepScanned = cursor.scanned + scanned;
    const sweepFailed = cursor.failed_batches + failed;
    if (batches > failed) await bumpOp(env.DB, "card_heat", "batch", "success", batches - failed);
    if (failed) await bumpOp(env.DB, "card_heat", "batch", "error", failed);
    return { batches, failed, updated, talk_updated, scanned, ms: Date.now() - started, busy: false,
      ...(complete ? { cycle: { scanned: sweepScanned, failed: sweepFailed, ms: Date.now() - cursor.started_at } } : {}) };
  } finally {
    if (!saved) {
      await env.DB.prepare("UPDATE card_heat_sync_cursor SET lease='',lease_until=0 WHERE singleton=1 AND lease=?").bind(lease).run();
    }
  }
}
