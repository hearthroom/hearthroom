import { catalogCountSeedPage, catalogCountSources, projectedCatalogAndRatingCounts, projectedTopTags } from './cards';
import { HttpError, type Env } from './types';
import type { Zone } from './upstream';
import { filterPublicRows } from './work-read';

const CHANGE_BATCH = 50;
const MAX_PROJECTION_AGE_MS = 120_000;
const OUTBOX_RETENTION_SECONDS = 7 * 24 * 60 * 60;
const OUTBOX_PRUNE_BATCH = 250;
type SyncState = {
  through_seq: number;
  ready: number;
  needs_reset: number;
  seed_anchor: number | null;
  seed_after: number;
  seed_sweeping: number;
};
type SourceEvent = { seq: number; card_id: number | null };
type CatalogChange = {
  id: number;
  seq: number;
  zone: string | null;
  rating: string | null;
  tags: string | null;
};

async function sourceVersion(db: D1Database): Promise<{ revision: number; head: number }> {
  const row = await db.prepare(`
    SELECT revision, (SELECT COALESCE(MAX(seq), 0) FROM catalog_count_outbox) AS head
    FROM moderation_clock WHERE id=1
  `).first<{ revision: number; head: number }>();
  if (!row) throw new HttpError(503,'visibility_sync_pending');
  return row;
}

function catalogUpserts(catalog: D1Database, changes: CatalogChange[], guard: string, binds: number[]) {
  return catalog.prepare(`
    WITH changes AS (
      SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.seq') AS seq,
             json_extract(value,'$.zone') AS zone, json_extract(value,'$.rating') AS rating,
             json_extract(value,'$.tags') AS tags
      FROM json_each(?)
    )
    INSERT INTO catalog_count_cards(card_id,source_revision,zone,rating,tag_set)
    SELECT id,seq,zone,rating,tags FROM changes
    WHERE EXISTS(SELECT 1 FROM catalog_count_sync WHERE id=1 AND ${guard})
      AND (zone IS NOT NULL OR EXISTS(SELECT 1 FROM catalog_count_cards c WHERE c.card_id=changes.id))
    ON CONFLICT(card_id) DO UPDATE SET source_revision=excluded.source_revision,
      zone=excluded.zone, rating=excluded.rating, tag_set=excluded.tag_set
    WHERE excluded.source_revision > catalog_count_cards.source_revision
  `).bind(JSON.stringify(changes),...binds);
}

const readState = (catalog: D1Database) =>
  catalog.prepare('SELECT * FROM catalog_count_sync WHERE id=1').first<SyncState>();

export async function syncCatalogCountChanges(env: Env, catalog: D1Database) {
  const state = await readState(catalog);
  if (state?.ready !== 1) return {status:'needs_seed'} as const;

  const before = await sourceVersion(env.DB);
  const { results } = await env.DB.prepare(`
    SELECT seq, card_id FROM catalog_count_outbox WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?
  `).bind(state.through_seq,before.head,CHANGE_BATCH).all<SourceEvent>();
  const gap = results.some((event,index) => event.seq !== state.through_seq+index+1);
  if (before.head < state.through_seq || gap || results.some(event => event.card_id === null)) {
    const result = await catalog.prepare(`
      UPDATE catalog_count_sync SET ready=0, caught_up=0, needs_reset=?
      WHERE id=1 AND ready=1 AND through_seq=?
    `).bind(Number(before.head < state.through_seq),state.through_seq).run();
    return {status:result.meta.changes ? 'needs_seed' : 'superseded'} as const;
  }
  if (!results.length) {
    await catalog.prepare(`
      UPDATE catalog_count_sync SET source_revision=?, caught_up=1, applied_at=?
      WHERE id=1 AND ready=1 AND through_seq=?
    `).bind(before.revision,Date.now(),state.through_seq).run();
    return {status:'idle'} as const;
  }

  const latest = new Map<number, number>();
  for (const event of results) {
    if (event.card_id !== null) latest.set(event.card_id,event.seq);
  }
  const candidates = await catalogCountSources(env.DB,[...latest.keys()]);
  const { rows } = await filterPublicRows(env,candidates,'aggregate');
  const allowed = new Map(rows.map(row => [Number(row.id),row]));
  const changes: CatalogChange[] = [...latest.entries()].map(([id,seq]) => {
    const row = allowed.get(id);
    return {id,seq,zone:row?.zone ?? null,rating:row ? row.rating ?? 'none' : null,tags:row?.tags ?? null};
  });
  const after = await sourceVersion(env.DB);
  if (after.revision !== before.revision) throw new HttpError(503,'visibility_sync_pending');

  const through = results[results.length - 1]!.seq;
  const [, updated] = await catalog.batch([
    catalogUpserts(catalog,changes,'ready=1 AND through_seq=?',[state.through_seq]),
    catalog.prepare(`
      UPDATE catalog_count_sync SET through_seq=?, source_revision=?, caught_up=?, applied_at=?
      WHERE id=1 AND ready=1 AND through_seq=?
    `).bind(through,after.revision,Number(through >= after.head),Date.now(),state.through_seq),
  ]);
  return updated.meta.changes ? {status:'applied',through} as const : {status:'superseded'} as const;
}

const SEED_PAGE = 100;

/** Seed and reconcile in bounded steps. Readers stay on the current implementation until the outbox catches up. */
export async function seedCatalogCounts(env: Env, catalog: D1Database) {
  const state = await readState(catalog);
  if (!state || state.ready || state.needs_reset) return;
  const before = await sourceVersion(env.DB);
  // A source-only restore requires resetting the projection before replaying sequence numbers.
  if (before.head < state.through_seq) return;
  if (state.seed_anchor === null) {
    await catalog.prepare(`
      UPDATE catalog_count_sync SET seed_anchor=?, seed_after=0, seed_sweeping=0
      WHERE id=1 AND ready=0 AND seed_anchor IS NULL
    `).bind(Math.max(before.head,state.through_seq)).run();
    return;
  }

  const anchor = state.seed_anchor;
  if (state.seed_sweeping) {
    const cleared = await catalog.prepare(`
      UPDATE catalog_count_cards SET source_revision=?, zone=NULL, rating=NULL, tag_set=NULL
      WHERE card_id IN (
        SELECT card_id FROM catalog_count_cards WHERE source_revision < ? AND zone IS NOT NULL
        ORDER BY source_revision,card_id LIMIT ?
      ) AND EXISTS(
        SELECT 1 FROM catalog_count_sync WHERE id=1 AND ready=0 AND seed_sweeping=1 AND seed_anchor=?
      )
    `).bind(anchor,anchor,SEED_PAGE,anchor).run();
    if (cleared.meta.changes) return;
    await catalog.prepare(`
      UPDATE catalog_count_sync SET through_seq=?, source_revision=?, ready=1, caught_up=?, applied_at=?,
        seed_anchor=NULL, seed_after=0, seed_sweeping=0
      WHERE id=1 AND ready=0 AND seed_sweeping=1 AND seed_anchor=?
        AND NOT EXISTS(SELECT 1 FROM catalog_count_cards WHERE source_revision < ? AND zone IS NOT NULL)
    `).bind(anchor,before.revision,Number(anchor>=before.head),Date.now(),anchor,anchor).run();
    return;
  }

  const page = await catalogCountSeedPage(env.DB,state.seed_after,SEED_PAGE);
  const { rows } = await filterPublicRows(env,page,'aggregate');
  if (rows.length !== page.length || (await sourceVersion(env.DB)).revision !== before.revision)
    throw new HttpError(503,'visibility_sync_pending');
  const changes = rows.map(row => ({
    id:Number(row.id),seq:anchor,zone:row.zone,rating:row.rating??'none',tags:row.tags,
  }));
  const guard = 'ready=0 AND seed_sweeping=0 AND seed_anchor=? AND seed_after=?';
  await catalog.batch([
    catalogUpserts(catalog,changes,guard,[anchor,state.seed_after]),
    catalog.prepare(`
      UPDATE catalog_count_sync SET seed_after=?, seed_sweeping=? WHERE id=1 AND ${guard}
    `).bind(Number(page.at(-1)?.id ?? state.seed_after),Number(page.length<SEED_PAGE),anchor,state.seed_after),
  ]);
}

async function pruneCatalogCountOutbox(db: D1Database, catalog: D1Database, scheduledAt: number) {
  const state = await readState(catalog);
  if (state?.ready !== 1 || state.through_seq === 0) return;
  // Retain the last checkpoint so MAX(seq) stays monotonic even in a quiet catalog.
  await db.prepare(`
    DELETE FROM catalog_count_outbox
    WHERE seq IN (SELECT seq FROM catalog_count_outbox WHERE seq<? ORDER BY seq LIMIT ?)
      AND changed_at<?
  `).bind(state.through_seq,OUTBOX_PRUNE_BATCH,Math.floor(scheduledAt/1000)-OUTBOX_RETENTION_SECONDS).run();
}

export async function maintainCatalogCounts(env: Env, scheduledAt = Date.now()) {
  const catalog = env.PUBLIC_CATALOG;
  if (!catalog) return;
  const result = await syncCatalogCountChanges(env,catalog);
  if (result.status === 'needs_seed') await seedCatalogCounts(env,catalog);
  else if (Math.floor(scheduledAt/60_000)%5 === 2) await pruneCatalogCountOutbox(env.DB,catalog,scheduledAt);
}

async function readCatalogProjection<T>(
  source: D1Database,
  catalog: D1Database,
  revision: number,
  compute: () => Promise<T>,
): Promise<T | null> {
  const checkpoint = (head:number) => catalog.prepare(`
    SELECT through_seq FROM catalog_count_sync
    WHERE id=1 AND ready=1 AND caught_up=1 AND source_revision=? AND through_seq=? AND applied_at>?
  `).bind(revision,head,Date.now()-MAX_PROJECTION_AGE_MS).first<number>('through_seq');
  try {
    const before = await sourceVersion(source);
    if (before.revision !== revision || await checkpoint(before.head) === null) return null;
    const body = await compute();
    const after = await sourceVersion(source);
    if (before.head !== after.head || before.revision !== after.revision) return null;
    return await checkpoint(before.head) === before.head ? body : null;
  } catch {
    return null;
  }
}


export async function tryProjectedCatalogCounts(
  env: Env,
  scope: Parameters<typeof projectedCatalogAndRatingCounts>[1],
  revision: number,
) {
  const catalog = env.PUBLIC_CATALOG;
  if (!catalog || env.PUBLIC_CATALOG_COUNTS_ENABLED !== 'true') return null;
  return readCatalogProjection(env.DB,catalog,revision,()=>projectedCatalogAndRatingCounts(catalog,scope));
}

export async function tryProjectedTopTags(env: Env, revision: number, zone: Zone | undefined, limit: number, query: string | undefined, offset: number) {
  const catalog = env.PUBLIC_CATALOG;
  if (!catalog || env.PUBLIC_CATALOG_TAGS_ENABLED !== 'true') return null;
  return readCatalogProjection(env.DB,catalog,revision,()=>projectedTopTags(catalog,zone,limit,query,offset));
}
