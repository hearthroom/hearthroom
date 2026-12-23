import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { catalogTagCounts, decorateCardRows, getCard, getCardSaveTarget, getPublicCard, upsertCard } from '../src/cards';
import { saveScope } from '../src/saves';
import { resetDb, role } from './helpers';

function withPlans() {
  const plans: string[][] = [];
  const reads: number[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          const stmt = env.DB.prepare(sql).bind(...values);
          async function explain() {
            const result = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values).all<{ detail: string }>();
            plans.push(result.results.map(row => row.detail));
          }
          return {
            async first() { await explain(); const result = await stmt.all(); reads.push(result.meta.rows_read); return result.results[0] ?? null; },
            async all() { await explain(); const result = await stmt.all(); reads.push(result.meta.rows_read); return result; },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, plans, reads };
}

it.each([
  { name: 'public', lookup: getPublicCard },
  { name: 'provider-scoped', lookup: getCard },
])('$name lookup seeks card and hosting identifiers by index', async ({ lookup }) => {
  const { db, plans } = withPlans();
  await lookup(db, 'missing-role');
  expect(plans).toHaveLength(1);
  const plan = plans[0].join('\n');
  expect(plan).toMatch(/SEARCH .*USING INTEGER PRIMARY KEY/);
  expect(plan).not.toMatch(/SCAN (?:c|cards|v|r|hosting_versions|hosting_replicas)\b/);
  expect(plan).not.toMatch(/SEARCH .*\(provider=\?\)/);
});

it('seeks all save versions by card ID after resolving the role without presentation joins', async () => {
  await resetDb();
  const { id } = await upsertCard(env.DB, role({ roleId: 'save-source' }), 1);
  // Seed favorites so an accidental join/count on member_favorites shows up in both plan and rows_read.
  for (let i = 0; i < 20; i++) {
    await env.DB.prepare('INSERT INTO members (id, handle, created_at) VALUES (?, ?, 1)').bind(`m-${i}`, `fav_${i}`).run();
    await env.DB.prepare('INSERT INTO member_favorites (member_id, card_id, created_at) VALUES (?, ?, 1)').bind(`m-${i}`, Number(id)).run();
  }
  const { db, plans, reads } = withPlans();
  expect(await saveScope(db, 'save-source')).toEqual({ key: `card:${id}`, ids: [`card:${id}`, 'save-source'] });
  expect(plans).toHaveLength(2);
  const cardPlan = plans[0].join('\n');
  expect(cardPlan).not.toMatch(/SCAN (?:c|cards|v|r|hosting_versions|hosting_replicas)\b/);
  expect(cardPlan).not.toMatch(/member_favorites|rank_awards|members|card_numbers|card_quality|review_submissions|fandom_entities|member_identities|member_connections/);
  expect(reads[0]).toBeLessThan(10);
  expect(plans[1].join('\n')).not.toMatch(/SCAN (?:v|r|hosting_versions|hosting_replicas)\b/);

  const numeric = withPlans();
  expect(await saveScope(numeric.db, id)).toEqual({ key: `card:${id}`, ids: [`card:${id}`, id, 'save-source'] });
  expect(numeric.plans[0].join('\n')).toMatch(/SEARCH c USING INTEGER PRIMARY KEY/);
  expect(numeric.reads[0]).toBeLessThanOrEqual(2);
});

it('aggregates raw tag combinations once, with duplicate locale aliases counted once per card', async () => {
  await resetDb();
  await upsertCard(env.DB, role({ roleId: 'tag-source', tags: ['劇情', '剧情', 'Story'] }), 1);
  const { db, plans } = withPlans();
  expect(await catalogTagCounts(db, { allowNsfw: false })).toMatchObject({ story: 1 });
  expect(plans).toHaveLength(1);
  const plan = plans[0].join('\n');
  expect(plan).not.toMatch(/MATERIALIZE catalog|SCAN t VIRTUAL TABLE/);
  expect(plan).toContain('USE TEMP B-TREE FOR GROUP BY');
});

it('keeps numeric identity, provider preference and legacy tie order on collisions', async () => {
  await resetDb();
  const now = Date.now();
  const older = await upsertCard(env.DB, role({ roleId: 'legacy' }), now);
  const newer = await upsertCard(env.DB, role({ roleId: 'another' }), now + 1);
  const other = await upsertCard(env.DB, role({ roleId: 'legacy' }), now, { provider: 'retired' });
  await env.DB.prepare('UPDATE cards SET approved_hosted_role_id = ? WHERE id = ?').bind('legacy', newer.id).run();
  expect((await getPublicCard(env.DB, 'legacy'))?.id).toBe(older.id);
  expect((await getPublicCard(env.DB, 'legacy', 'retired'))?.id).toBe(other.id);
  expect((await getCardSaveTarget(env.DB, 'legacy'))?.id).toBe(older.id);
  expect((await getCardSaveTarget(env.DB, 'legacy', 'retired'))?.id).toBe(other.id);
  expect((await getCard(env.DB, 'legacy'))?.id).toBe(newer.id);
  expect((await getCard(env.DB, older.id, 'retired'))?.id).toBe(older.id);
  // Noncanonical numeric inputs still participate in the old SQLite equality comparison.
  expect((await getPublicCard(env.DB, `0${older.id}`, 'retired'))?.id).toBe(older.id);
  expect((await getCardSaveTarget(env.DB, `0${older.id}`, 'retired'))?.id).toBe(older.id);
});

it('keeps the distinct approval and replica readiness rules for historical versions', async () => {
  await resetDb();
  const { id } = await upsertCard(env.DB, role({ roleId: 'original' }), 1);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hosting_versions
      (version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at)
      VALUES ('v1','w','m','op1','original','arkolink','primary-old',?,'approved',1),
             ('v2','w','m','op2','original','arkolink','primary-draft',?,'preparing',2)`).bind(id, id),
    env.DB.prepare(`INSERT INTO hosting_replicas (version_id, provider, source_role_id, hosted_revision_id, state, created_at)
      VALUES ('v1','arkolink','original','failed-replica','failed',1),
             ('v1','retired','copy','ready-replica','ready',1),
             ('v2','arkolink','original','draft-replica','ready',2)`),
  ]);
  expect((await getPublicCard(env.DB, 'ready-replica', 'retired'))?.id).toBe(id);
  expect((await getCardSaveTarget(env.DB, 'ready-replica', 'retired'))?.id).toBe(id);
  for (const rejected of ['failed-replica', 'draft-replica', 'primary-old', 'primary-draft']) {
    expect(await getPublicCard(env.DB, rejected)).toBeNull();
  }
  // Saves belong to the card, so any revision it has had resolves to it; a page can outlive its version.
  for (const revision of ['draft-replica', 'primary-old', 'primary-draft']) {
    expect((await getCardSaveTarget(env.DB, revision))?.id).toBe(id);
  }
  expect(await getCardSaveTarget(env.DB, 'failed-replica')).toBeNull();
  expect((await getCard(env.DB, 'primary-old'))?.id).toBe(id);
  expect(await getCard(env.DB, 'primary-old', 'retired')).toBeNull();
  expect(await getCard(env.DB, 'primary-draft')).toBeNull();
  expect(await getCard(env.DB, 'ready-replica')).toBeNull();
  // A live identifier wins over another card's past version, even an older card's.
  const live = await upsertCard(env.DB, role({ roleId: 'primary-old' }), 3);
  expect((await getCardSaveTarget(env.DB, 'primary-old'))?.id).toBe(live.id);
});


it('hydrates single and captured card rows with one version lookup per card', async () => {
  await resetDb();
  const versioned = await upsertCard(env.DB, role({ roleId: 'versioned' }), 10);
  const legacy = await upsertCard(env.DB, role({ roleId: 'unversioned' }), 20);
  await env.DB.prepare(`INSERT INTO hosting_versions
    (version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at,published_at,update_kind,update_note)
    VALUES ('presentation-version','w','m','op','versioned','arkolink',?,'approved',30,40,'minor','test note')`).bind(versioned.id).run();
  await env.DB.prepare("UPDATE cards SET approved_version_id='presentation-version' WHERE id=?").bind(versioned.id).run();

  const { db, plans, reads } = withPlans();
  const single = await getCard(db, versioned.id);
  const older = await getCard(db, legacy.id);
  expect(single).toMatchObject({ id: versioned.id, updated_at: 40, update_kind: 'minor', update_note: 'test note' });
  expect(older).toMatchObject({ id: legacy.id, updated_at: 20, update_kind: null, update_note: null });
  // The projection uses the captured publication, even if the underlying card changes.
  await env.DB.prepare('UPDATE cards SET approved_version_id=NULL WHERE id=?').bind(versioned.id).run();
  expect(await decorateCardRows(db, [single!, older!])).toEqual([single, older]);

  console.log('Card presentation reads and plans', reads, plans);
  for (const plan of plans) {
    expect(plan.filter(line => /SEARCH .*sqlite_autoindex_hosting_versions_1.*version_id=/.test(line))).toHaveLength(1);
  }
});
