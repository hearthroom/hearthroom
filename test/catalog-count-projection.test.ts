import { applyD1Migrations, createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { ADULT_TAG_KEYS } from '../shared/tag-catalog';
import { expect, it } from 'vitest';
import { catalogAndRatingCounts, projectedCatalogAndRatingCounts, projectedTopTags, topTags } from '../src/cards';
import { maintainCatalogCounts, syncCatalogCountChanges, tryProjectedCatalogCounts } from '../src/public-catalog-counts';
import worker from '../src/index';

it('matches the existing count contract from a separate catalog D1', async () => {
  const catalog = env.TEST_PUBLIC_CATALOG;
  await applyD1Migrations(catalog, env.TEST_CATALOG_MIGRATIONS);
  const rows = [
    { id: 910001, zone: 'zh', rating: null, tags: '["劇情","Story","劇情"]' },
    { id: 910002, zone: 'all', rating: 'PG12', tags: '["Adventure","Story"]' },
    { id: 910003, zone: 'ja', rating: 'R', tags: '["Story"]' },
    { id: 910004, zone: 'zh', rating: 'G', tags: '{"primary":"Story","extra":"Adventure"}' },
  ];
  const cards = env.DB.prepare(`INSERT INTO cards
    (id,source_role_id,author_num_id,registered_at,last_synced_at,search_text,status,tags,zone,rating,provider)
    VALUES (?, ?, 900001, 1, 1, 'fixture', 'approved', ?, ?, ?, 'arkolink')`);
  const projection = catalog.prepare(`INSERT INTO catalog_count_cards
    (card_id,source_revision,zone,rating,tag_set) VALUES (?,1,?,?,?)`);
  await env.DB.batch(rows.map(row => cards.bind(row.id,`count-fixture-${row.id}`,row.tags,row.zone,row.rating)));
  await catalog.batch(rows.map(row => projection.bind(row.id,row.zone,row.rating ?? 'none',row.tags)));
  try {
    const scopes: Array<Parameters<typeof catalogAndRatingCounts>[1]> = [
      { zone: 'zh', allowNsfw: false, maxRating: 'G' },
      { zone: 'zh', allowNsfw: false, maxRating: 'PG15' },
      { zone: 'ja', allowNsfw: false },
      { zone: 'ja', allowNsfw: true, tagGroups: [['Story','劇情']] },
      { allowNsfw: false, tagGroups: [['Story'],['Adventure']], excludeTags: ['劇情'] },
      { allowNsfw: true, excludeTags: ['Adventure'] },
    ];
    for (const scope of scopes) {
      const expected = await catalogAndRatingCounts(env.DB, scope);
      expect(await projectedCatalogAndRatingCounts(catalog, scope)).toEqual(expected);
    }
    for (const [zone,limit,query,offset] of [
      ['zh',20,undefined,0],
      ['ja',20,undefined,0],
      ['zh',1,'Story',0],
      [undefined,1,undefined,1],
    ] as const) {
      expect(await projectedTopTags(catalog,zone,limit,query,offset))
        .toEqual(await topTags(env.DB,zone,limit,query,offset));
    }
    const plain = await projectedCatalogAndRatingCounts(catalog, { zone: 'zh', allowNsfw: false });
    expect(plain.ratings).toMatchObject({ G: 1, PG12: 1, R: 0, none: 1 });
  } finally {
    await env.DB.prepare('DELETE FROM cards WHERE id IN (910001,910002,910003,910004)').run();
    await catalog.prepare('DELETE FROM catalog_count_cards').run();
  }
});

it('keeps the read gate closed during backfill and replays a change from after its anchor', async () => {
  const catalog = env.TEST_PUBLIC_CATALOG;
  await applyD1Migrations(catalog, env.TEST_CATALOG_MIGRATIONS);
  await catalog.prepare("UPDATE catalog_count_sync SET ready=0,caught_up=0,seed_anchor=NULL WHERE id=1").run();
  const bindings = {...env, PUBLIC_CATALOG:catalog, PUBLIC_CATALOG_COUNTS_ENABLED:'true'};
  const scope = {zone:'zh',allowNsfw:false};
  const revision = () => env.DB.prepare("SELECT revision FROM moderation_clock WHERE id=1").first<number>("revision");
  try {
    await env.DB.prepare(`INSERT INTO cards
      (id,source_role_id,author_num_id,registered_at,last_synced_at,search_text,status,tags,zone,rating,provider)
      VALUES (910201,'seed-fixture',900001,1,1,'fixture','approved','["Story"]','zh','G','arkolink')`).run();
    await maintainCatalogCounts(bindings);
    await maintainCatalogCounts(bindings);
    expect(await tryProjectedCatalogCounts(bindings,scope,(await revision())!)).toBeNull();

    await env.DB.prepare("UPDATE cards SET rating='PG12' WHERE id=910201").run();
    await maintainCatalogCounts(bindings);
    expect(await tryProjectedCatalogCounts(bindings,scope,(await revision())!)).toBeNull();
    await maintainCatalogCounts(bindings);
    const counts = await tryProjectedCatalogCounts(bindings,scope,(await revision())!);
    expect(counts?.ratings).toMatchObject({G:0,PG12:1});
    expect(await tryProjectedCatalogCounts({...bindings,PUBLIC_CATALOG_COUNTS_ENABLED:'false'},scope,(await revision())!)).toBeNull();

    const details: (string | null | undefined)[] = [];
    const cache: (string | null)[] = [];
    const read = async (enabled: string, path = '/v1/tags/counts?zone=zh') => {
      const flags = { PUBLIC_CATALOG_TAGS_ENABLED: enabled };
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request('https://catalog-counts.test'+path), {
        ...bindings,
        ...flags,
        PUBLIC_CATALOG_COUNTS_ENABLED: enabled,
        PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS: '1800',
        ANALYTICS_ENABLED: 'true',
        EVENTS:{writeDataPoint: point => {
          const detail = point?.blobs?.[13];
          details.push(typeof detail === 'string' ? detail : undefined);
        }},
      },ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      cache.push(response.headers.get("X-Cache"));
      return response.json();
    };
    // 沒開成人內容的人拿到的張數不含成人類型（src/adult-tags.ts）
    const publicCounts = { ...counts!, counts: Object.fromEntries(Object.entries(counts!.counts).filter(([key]) => !ADULT_TAG_KEYS.has(key))) };
    expect(await read('true')).toEqual(publicCounts);
    expect(details.splice(0)).toEqual(['tag_counts_projection']);
    expect(await read('false')).toEqual(publicCounts);
    expect(details).not.toContain('tag_counts_projection');
    details.length=0;
    const tags = await read('true','/v1/tags?zone=zh&limit=1');
    expect(tags).toEqual({items:[{tag:'Story',n:1}],hasNext:false,limit:1,offset:0});
    expect(details.splice(0)).toEqual(['tag_frequency_projection']);
    expect(await read('false','/v1/tags?zone=zh&limit=1')).toEqual(tags);
    expect(cache.slice(-2)).toEqual(['miss','miss']);
    expect(details).not.toContain('tag_frequency_projection');
    const beforeChange = await revision();
    await env.DB.prepare("UPDATE cards SET tags='[]' WHERE id=910201").run();
    expect(await revision()).toBe(beforeChange);
    expect(await tryProjectedCatalogCounts(bindings,scope,beforeChange!)).toBeNull();
    await maintainCatalogCounts(bindings);
    expect((await tryProjectedCatalogCounts(bindings,scope,beforeChange!))?.counts.story).toBe(0);
  } finally {
    await env.DB.prepare('DELETE FROM cards WHERE id=910201').run();
    await catalog.prepare('DELETE FROM catalog_count_cards').run();
  }
});

it('applies source deltas to the independent database without publishing an exclusion reset', async () => {
  const catalog = env.TEST_PUBLIC_CATALOG;
  await applyD1Migrations(catalog, env.TEST_CATALOG_MIGRATIONS);
  const checkpoint = (await env.DB.prepare("SELECT MAX(seq) AS seq FROM catalog_count_outbox").first<number>("seq")) ?? 0;
  await catalog.prepare("UPDATE catalog_count_sync SET ready=1, through_seq=? WHERE id=1").bind(checkpoint).run();
  try {
    await env.DB.prepare(`INSERT INTO cards
      (id,source_role_id,author_num_id,registered_at,last_synced_at,search_text,status,tags,zone,rating,provider)
      VALUES (910101,'count-delta',900001,1,1,'fixture','approved','["Story"]','zh','G','arkolink')`).run();
    expect((await syncCatalogCountChanges(env, catalog)).status).toBe('applied');
    expect((await projectedCatalogAndRatingCounts(catalog, {zone:'zh',allowNsfw:false})).ratings.G).toBe(1);
    expect((await syncCatalogCountChanges(env, catalog)).status).toBe('idle');

    await env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=910101").run();
    expect((await syncCatalogCountChanges(env, catalog)).status).toBe('applied');
    expect((await projectedCatalogAndRatingCounts(catalog, {zone:'zh',allowNsfw:false})).ratings.G).toBe(0);
    const tombstone = await catalog.prepare("SELECT zone, rating, tag_set FROM catalog_count_cards WHERE card_id=910101").first();
    expect(tombstone).toEqual({zone:null,rating:null,tag_set:null});

    await env.DB.prepare("UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1").run();
    expect((await syncCatalogCountChanges(env, catalog)).status).toBe('needs_seed');
    expect(await catalog.prepare("SELECT ready FROM catalog_count_sync WHERE id=1").first("ready")).toBe(0);
  } finally {
    await env.DB.prepare('DELETE FROM cards WHERE id=910101').run();
    await catalog.prepare('DELETE FROM catalog_count_cards').run();
  }
});

it('requires a reseed when a restored projection checkpoint predates retained outbox entries', async () => {
  const catalog = env.TEST_PUBLIC_CATALOG;
  await applyD1Migrations(catalog, env.TEST_CATALOG_MIGRATIONS);
  const source = env.DB.prepare('INSERT INTO catalog_count_outbox(card_id) VALUES(?) RETURNING seq');
  const beforeGap = (await source.bind(910301).first<number>('seq'))!;
  const removed = (await source.bind(910302).first<number>('seq'))!;
  await source.bind(910303).run();
  await env.DB.prepare('DELETE FROM catalog_count_outbox WHERE seq=?').bind(removed).run();
  await catalog.prepare('UPDATE catalog_count_sync SET ready=1, caught_up=1, through_seq=? WHERE id=1').bind(beforeGap).run();

  expect((await syncCatalogCountChanges(env, catalog)).status).toBe('needs_seed');
  expect(await catalog.prepare('SELECT ready, caught_up, through_seq FROM catalog_count_sync WHERE id=1').first())
    .toEqual({ready:0,caught_up:0,through_seq:beforeGap});
});
