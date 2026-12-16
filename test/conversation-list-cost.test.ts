import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { libraryRoutes } from '../src/library';
import worker from '../src/index';
import { bindOwnedHistory, ownedHistory } from '../src/owned-history';
import { upstream } from '../src/upstream';
import type { Env } from '../src/types';
import { bearer, makeMember, resetDb, restoreUpstream, whoAmI } from './helpers';

beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

async function seedHistory() {
  whoAmI(11);
  const member = await makeMember(11);
  const other = await makeMember(12);
  await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<32)
    INSERT INTO cards(id,provider,source_role_id,approved_hosted_role_id,author_num_id,registered_at,last_synced_at,status,rating)
    SELECT 100000+x,'arkolink','cost-source-'||x,'cost-revision-'||x||'-4',11,1,1,'approved','G' FROM n`).run();
  await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<2400)
    INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status,rating)
    SELECT 101000+x,'arkolink','unrelated-source-'||x,12,1,1,'approved','G' FROM n`).run();
  await env.DB.prepare(`INSERT INTO card_numbers(num,provider,source_role_id)
    SELECT id,provider,source_role_id FROM cards WHERE id<101000`).run();
  await env.DB.prepare(`INSERT INTO works(id,member_id,source_provider,source_role_id,created_at)
    SELECT 'cost-work-'||(id-100000),?,'arkolink',source_role_id,1 FROM cards WHERE id<101000`).bind(member).run();
  await env.DB.prepare(`WITH RECURSIVE versions(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM versions WHERE v<4)
    INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,state,created_at,rating)
    SELECT 'cost-version-'||(c.id-100000)||'-'||v,'cost-work-'||(c.id-100000),?,
      'cost-operation-'||(c.id-100000)||'-'||v,c.source_role_id,'arkolink',
      'cost-revision-'||(c.id-100000)||'-'||v,'approved',1,'G'
    FROM cards c CROSS JOIN versions WHERE c.id<101000`).bind(member).run();
  await env.DB.prepare(`INSERT INTO hosting_replicas(version_id,provider,source_role_id,hosted_revision_id,state,created_at)
    SELECT version_id,provider,source_role_id,hosted_revision_id,'ready',1 FROM hosting_versions`).run();
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    SELECT ?,provider,hosted_revision_id,'conversation-'||hosted_revision_id,1,
      CAST(substr(source_role_id,13) AS INTEGER)*10+CAST(substr(hosted_revision_id,-1) AS INTEGER)
    FROM hosting_versions`).bind(member).run();
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    SELECT ?,provider,source_role_id,'other-'||id,1,id FROM cards WHERE id>101000`).bind(other).run();
  vi.spyOn(ownedHistory, 'read').mockImplementation(async (_env, _token, id) => ({
    conversationId: id, roleId: id.slice('conversation-'.length), canGenerate: true,
  }));
  return member;
}

type Sample = { sql: string; values: unknown[]; reads: number };
async function readLibrary(path: string, samples?: Sample[], queryPrefix = '') {
  const db = samples ? new Proxy(env.DB, { get(target, key) {
    if (key !== 'prepare') {
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    }
    return (sql: string) => {
      const stmt = target.prepare(sql);
      if (!sql.startsWith(queryPrefix)) return stmt;
      return { bind: (...values: unknown[]) => ({ all: async () => {
        const result = await stmt.bind(...values).all();
        samples.push({ sql, values, reads: result.meta.rows_read });
        return result;
      } }) };
    };
  } }) as D1Database : env.DB;
  const context = createExecutionContext();
  const app = samples ? libraryRoutes : worker;
  const response = await app.fetch(new Request(`https://c.test/v1/me/conversations${path}`, {
    headers: bearer(),
  }), { ...env, DB: db } as Env, context);
  await waitOnExecutionContext(context);
  return response;
}

async function readPage(page: number, samples: Sample[]) {
  const response = await readLibrary(`?pageNum=${page}`, samples, 'WITH pointers AS MATERIALIZED');
  expect(response.status).toBe(200);
  return await response.json() as {
    conversations: { cardNumber: number; conversationRoleId: string; conversationId: string }[];
    hasNextPage: boolean;
  };
}

it.each([false, true])('reads one saved conversation through bounded card lookups with analyzed statistics=%s', async analyzed => {
  await seedHistory();
  if (analyzed) await env.DB.exec('ANALYZE');
  const samples: Sample[] = [];
  const response = await readLibrary('/conversation-cost-revision-7-4?provider=arkolink', samples, 'WITH resume_rows');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    provider: 'arkolink', roleId: 'cost-revision-7-4', pointerRoleId: 'cost-revision-7-4',
    cardNumber: 100007, canResumeExact: false,
  });
  expect(samples).toHaveLength(1);
  const [sample] = samples;
  const plan = (await env.DB.prepare('EXPLAIN QUERY PLAN ' + sample.sql)
    .bind(...sample.values).all<{ detail: string }>()).results.map(row => row.detail).join('\n');
  console.log('conversation-resume card lookup', JSON.stringify({ reads: sample.reads, plan }));
  expect(sample.reads).toBeLessThan(250);
  expect(plan).toContain('SEARCH c USING INTEGER PRIMARY KEY');
  expect(plan).toContain('uniq_cards_provider_role');
  expect(plan).toContain('idx_cards_approved_hosted_role');
  expect(plan).toContain('MATERIALIZE resume_rows');
});

it.each([false, true])('seeks matching cards and preserves pages with analyzed statistics=%s', async analyzed => {
  await seedHistory();
  if (analyzed) await env.DB.exec('ANALYZE');
  const samples: Sample[] = [];
  const first = await readPage(1, samples);
  expect(first.conversations.map(row => row.cardNumber)).toEqual(Array.from({ length: 24 }, (_, i) => 100032-i));
  expect(first.conversations.every(row => row.conversationRoleId.endsWith('-4'))).toBe(true);
  expect(first.hasNextPage).toBe(true);
  const last = await readPage(2, samples);
  expect(last.conversations.map(row => row.cardNumber)).toEqual(Array.from({ length: 8 }, (_, i) => 100008-i));
  expect(last.hasNextPage).toBe(false);
  expect(samples).toHaveLength(4); // Each page expands once for four versions per card.
  const plan = (await env.DB.prepare('EXPLAIN QUERY PLAN '+samples[0].sql)
    .bind(...samples[0].values).all<{ detail: string }>()).results.map(row => row.detail).join('\n');
  console.log('conversation-list card lookup', JSON.stringify({ reads: samples.map(s => s.reads), plan }));
  for (const sample of samples) expect(sample.reads).toBeLessThan(5000);
  expect(plan).toContain('SEARCH c USING INTEGER PRIMARY KEY');
});

it('keeps the original card in a hosted collision and deduplicates a double match on resume', async () => {
  whoAmI(11);
  const member = await makeMember(11);
  await env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,approved_hosted_role_id,author_num_id,registered_at,last_synced_at)
    VALUES (100002,'arkolink','shared','current',11,2,1),
           (100001,'arkolink','aaa-hosted','shared',11,1,1),
           (100003,'arkolink','self','self',11,1,1),
           (100004,'retired','aaa-other-provider','shared',11,1,1)`).run();
  await env.DB.prepare('INSERT INTO card_numbers(num,provider,source_role_id) SELECT id,provider,source_role_id FROM cards').run();
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    VALUES (?,'arkolink','shared','conversation-shared',1,1),
           (?,'arkolink','self','conversation-self',1,1),
           (?,'arkolink','unknown','conversation-unknown',1,1)`).bind(member, member, member).run();
  const read = vi.spyOn(ownedHistory, 'read').mockResolvedValue(null);
  const resume = (name: string) => readLibrary(`/conversation-${name}?provider=harbor`);
  const ambiguous = await resume('shared');
  expect(ambiguous.status).toBe(503);
  expect(await ambiguous.json()).toMatchObject({ error: 'conversation_binding_unavailable' });
  read.mockResolvedValueOnce({ conversationId: 'conversation-shared', roleId: 'shared', canGenerate: true });
  const qualified = await resume('shared');
  expect(qualified.status).toBe(200);
  expect(await qualified.json()).toMatchObject({ roleId: 'shared', cardNumber: 100002 });
  const double = await resume('self');
  expect(double.status).toBe(200);
  expect(await double.json()).toMatchObject({ roleId: 'self', cardNumber: 100003 });
  const missing = await resume('unknown');
  expect(missing.status).toBe(200);
  expect(await missing.json()).toMatchObject({ roleId: 'unknown', cardNumber: null });
});

it('keeps the saved-conversation row budget ahead of Provider ownership checks', async () => {
  whoAmI(11);
  const member = await makeMember(11);
  await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220)
    INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    SELECT ?,'arkolink','over-budget-'||x,'over-budget',1,1 FROM n`).bind(member).run();
  const read = vi.spyOn(ownedHistory, 'read');
  const response = await readLibrary('/over-budget?provider=harbor');
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: 'conversation_read_budget_exceeded' });
  expect(read).not.toHaveBeenCalled();
});

it('keeps every source/hosted collision, deduplicates a double match and retains an unknown role', async () => {
  whoAmI(11);
  const member = await makeMember(11);
  await env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,approved_hosted_role_id,author_num_id,registered_at,last_synced_at)
    VALUES (100001,'arkolink','shared','current-a',11,1,1),
           (100002,'arkolink','second','shared',11,1,1),
           (100003,'arkolink','third','shared',11,1,1),
           (100004,'arkolink','self','self',11,1,1),
           (100005,'retired','foreign','shared',11,1,1)`).run();
  await env.DB.prepare('INSERT INTO card_numbers(num,provider,source_role_id) SELECT id,provider,source_role_id FROM cards').run();
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    VALUES (?,'arkolink','shared','conversation-shared',1,3),
           (?,'arkolink','self','conversation-self',1,2),
           (?,'arkolink','unknown','conversation-unknown',1,1)`).bind(member, member, member).run();
  vi.spyOn(ownedHistory, 'read').mockImplementation(async (_env, _token, id) => ({
    conversationId: id, roleId: id.slice('conversation-'.length), canGenerate: true,
  }));
  vi.spyOn(upstream, 'fetchRole').mockRejectedValue(new Error('synthetic missing role'));
  const rows = await readPage(1, []);
  expect(rows.conversations).toHaveLength(5);
  expect(rows.conversations.filter(r => r.cardNumber !== null).map(r => r.cardNumber).sort())
    .toEqual([100001, 100002, 100003, 100004]);
  expect(rows.conversations.filter(r => r.conversationId === 'conversation-self')).toHaveLength(1);
  expect(rows.conversations.find(r => r.conversationId === 'conversation-unknown')).toMatchObject({
    cardNumber: null, conversationRoleId: 'unknown',
  });
  expect(rows.hasNextPage).toBe(false);
});

it('uses the original work provider for a Harbor copy rather than a colliding Harbor card', async () => {
  whoAmI(11);
  const member = await makeMember(11);
  await env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,approved_hosted_role_id,author_num_id,registered_at,last_synced_at)
    VALUES (100001,'retired','original','original-revision',11,1,1),
           (100002,'arkolink','other','copy-revision',11,1,1)`).run();
  await env.DB.prepare('INSERT INTO card_numbers(num,provider,source_role_id) SELECT id,provider,source_role_id FROM cards').run();
  await env.DB.prepare(`INSERT INTO works(id,member_id,source_provider,source_role_id,created_at)
    VALUES ('copied-work',?,'retired','original',1)`).bind(member).run();
  await env.DB.prepare(`INSERT INTO work_copies(work_id,provider,external_id,role_id,status,updated_at)
    VALUES ('copied-work','arkolink',11,'copy-revision','complete',1)`).run();
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    VALUES (?,'arkolink','copy-revision','copied-conversation',1,1)`).bind(member).run();
  vi.spyOn(ownedHistory, 'read').mockResolvedValue({
    conversationId: 'copied-conversation', roleId: 'copy-revision', canGenerate: true,
  });
  const rows = await readPage(1, []);
  expect(rows.conversations).toMatchObject([{ cardNumber: 100001, conversationId: 'copied-conversation' }]);
  expect(rows.hasNextPage).toBe(false);
});

it('bounds lineage checks across historical revisions and rejects ambiguous works', async () => {
  const member = await seedHistory();
  await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<6600)
    INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,state,created_at)
    SELECT 'v-'||x,'cost-work-1',?,'op-'||x,'cost-source-1','arkolink','old-'||x,'retired',1 FROM n`).bind(member).run();
  const samples: Sample[] = [];
  const db = { prepare(sql: string) {
    return { bind: (...values: unknown[]) => ({ all: async () => {
      const result = await env.DB.prepare(sql).bind(...values).all();
      samples.push({ sql, values, reads: result.meta.rows_read });
      return result;
    } }) };
  } } as unknown as D1Database;
  const capability = { conversationId: 'saved', roleId: 'cost-source-1', canGenerate: true };
  const check = () => bindOwnedHistory({ ...env, DB: db } as Env, 'old-6600', 'saved', capability);
  expect(await check()).toEqual(capability);
  await env.DB.prepare("UPDATE hosting_versions SET work_id='cost-work-2',hosted_revision_id='old-6600' WHERE version_id='v-1'").run();
  expect(await check()).toBeNull();
  const plan = (await env.DB.prepare('EXPLAIN QUERY PLAN ' + samples[0].sql)
    .bind(...samples[0].values).all<{detail: string}>()).results.map(r => r.detail);
  console.log('lineage lookup', JSON.stringify({ reads: samples.map(s => s.reads), plan }));
  expect(Math.max(...samples.map(s => s.reads))).toBeLessThan(32);
});

it('bounds the first page when a member has a long distinct history',async()=>{
  const member=await seedHistory();
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    SELECT ?,provider,source_role_id,'conversation-'||source_role_id,1,id FROM cards WHERE id>101000`).bind(member).run();
  const samples:Sample[]=[];
  const first=await readPage(1,samples);
  expect(first.conversations).toHaveLength(24);
  expect(first.hasNextPage).toBe(true);
  expect(samples).toHaveLength(1);
  expect(samples[0].reads).toBeLessThan(1000);
  await env.DB.prepare(`INSERT INTO member_conversation_hides(member_id,provider,role_id,conversation_id,pointer_updated_at)
    SELECT member_id,provider,role_id,conversation_id,updated_at FROM member_conversations
    WHERE member_id=? ORDER BY updated_at DESC LIMIT 9`).bind(member).run();
  const filtered:Sample[]=[];
  const visible=await readPage(1,filtered);
  expect(visible.hasNextPage).toBe(true);
  expect(visible.conversations[0].cardNumber).toBeNull();
  expect(visible.conversations[0].conversationId).toBe('conversation-unrelated-source-2391');
  console.log('conversation page reads',samples.map(s=>s.reads),filtered.map(s=>s.reads));
  expect(filtered.reduce((n,s)=>n+s.reads,0)).toBeLessThan(3000);
});
