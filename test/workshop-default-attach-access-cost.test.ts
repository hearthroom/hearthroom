import { createExecutionContext, env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import worker from '../src/index';
import { upsertCard } from '../src/cards';
import { makeMember, resetDb, role } from './helpers';

it('bounds D1 reads for default DLC consent on a large Harbor catalog', async () => {
  await resetDb();
  const { id } = await upsertCard(env.DB, role({ roleId: 'fixture-source' }), 1);
  await env.DB.prepare("UPDATE cards SET status='approved',rating='G',approved_hosted_role_id='fixture-hosted' WHERE id=?").bind(id).run();
  await makeMember(77123);
  await env.DB.prepare("UPDATE members SET country_region='TW' WHERE id='member-77123'").run();

  const columns = (await env.DB.prepare('PRAGMA table_info(cards)').all<{
    name: string; pk: number; notnull: number; dflt_value: unknown;
  }>()).results.filter(column => !column.pk && column.notnull && column.dflt_value === null &&
    column.name !== 'provider' && column.name !== 'source_role_id').map(column => column.name);
  await env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000)
    INSERT INTO cards(provider, source_role_id, ${columns.join(',')})
    SELECT 'arkolink', 'fixture-padding-'||seq.n, ${columns.map(column => 'cards.' + column).join(',')}
    FROM seq, cards WHERE cards.id=?`).bind(id).run();

  const queries: { plan: string; reads: number }[] = [];
  const db = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        const statement = env.DB.prepare(sql).bind(...values);
        const collect = async () => {
          const plan = await env.DB.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...values).all<{ detail: string }>();
          const result = await statement.all();
          queries.push({ plan: plan.results.map(row => row.detail).join('\n'), reads: result.meta.rows_read });
          return result;
        };
        return { all: collect, async first() { return (await collect()).results[0] ?? null; } };
      } };
    },
  } as unknown as D1Database;

  const request = (roleID: string) => worker.fetch(
    new Request(`https://c.test/internal/workshop/default-attach-access?roleId=${roleID}&accountNumId=77123`, {
      headers: { 'X-Hosting-Key': 'fixture-key' },
    }), { ...env, HOSTING_SERVICE_KEY: 'fixture-key', DB: db }, createExecutionContext(),
  );
  for (const [roleID, status] of [['fixture-source', 200], ['fixture-hosted', 200], ['fixture-missing', 404]] as const) {
    queries.length = 0;
    expect((await request(roleID)).status).toBe(status);
    const cardLookup = queries.find(query => query.plan.includes('idx_cards_approved_hosted_role'));
    expect(cardLookup?.plan).toMatch(/USING .*INDEX .*\(provider=\? AND source_role_id=\?\)/);
    expect(cardLookup?.plan).toMatch(/USING INTEGER PRIMARY KEY/);
    expect(cardLookup?.plan).not.toMatch(/SEARCH cards .*\(provider=\?\)/);
    expect(queries.reduce((sum, query) => sum + query.reads, 0)).toBeLessThanOrEqual(8);
  }

  await env.DB.prepare("UPDATE cards SET approved_hosted_role_id='fixture-source' WHERE source_role_id='fixture-padding-1'").run();
  expect((await request('fixture-source')).status).toBe(404);
});

it('supplies the existing adult gate for an authorized owner source without listing the card', async () => {
  await resetDb();
  const owner = 77123;
  const other = 77124;
  await makeMember(owner);
  await makeMember(other);
  await env.DB.prepare("UPDATE members SET country_region='TW' WHERE id IN ('member-77123', 'member-77124')").run();
  const { id } = await upsertCard(env.DB, role({ roleId: 'fixture-private', authorNumId: owner }), 1);
  await env.DB.prepare("UPDATE cards SET status='unlisted',rating='PG12' WHERE id=?").bind(id).run();
  const access = (roleId: string, account: number, ownerPreview: boolean, hostingKey = 'fixture-key') => worker.fetch(
    new Request(`https://c.test/internal/workshop/default-attach-access?roleId=${roleId}&accountNumId=${account}${ownerPreview ? '&ownerPreview=1' : ''}`, {
      headers: { 'X-Hosting-Key': hostingKey },
    }), { ...env, HOSTING_SERVICE_KEY: 'fixture-key' }, createExecutionContext(),
  );

  const privateCard = await access('fixture-private', owner, true);
  expect(privateCard.status).toBe(200);
  expect(await privateCard.json()).toEqual({
    roleId: 'fixture-private', accountNumId: owner, rating: 'PG12', adultGate: 'confirmation_required',
  });
  expect((await access('fixture-private', other, true)).status).toBe(404);
  expect((await access('fixture-private', owner, false)).status).toBe(404);

  const draft = await access('fixture-unregistered-source', owner, true);
  expect(draft.status).toBe(200);
  expect(await draft.json()).toEqual({
    roleId: 'fixture-unregistered-source', accountNumId: owner, rating: 'G', adultGate: 'confirmation_required',
  });
  expect((await access('fixture-unregistered-source', owner, true, 'wrong-key')).status).toBe(401);
  expect((await access('fixture-unregistered-source', owner, false)).status).toBe(404);

  await env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE id=?").bind(id).run();
  expect((await access('fixture-private', owner, true)).status).toBe(404);
});
