import { env } from 'cloudflare:workers';
import { opsMetrics } from '../src/ops-metrics';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncCardQualityPlay } from '../src/card-quality-play-sync';

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM cards WHERE id BETWEEN 100001 AND 100101').run();
  await env.DB.prepare("UPDATE card_quality_play_sync SET cursor=0,lease='',lease_until=0 WHERE singleton=1").run();
});

describe('card quality play cron', () => {
  it('rejects incomplete source responses, retains the snapshot and releases its lease', async () => {
    await env.DB.prepare(`INSERT INTO cards (id, provider, source_role_id, author_num_id, author_name, status, registered_at, last_synced_at)
      VALUES (100001, 'arkolink', '07c5473a-bffc-47e7-a80e-1d87aa423d65', 11, 'Fixture', 'approved', 1, 1)`).run();
    let time = 1_000;
    const read = vi.fn()
      .mockImplementationOnce(async () => { time += 15; return {}; })
      .mockImplementationOnce(async () => {
        time += 23;
        return { '07c5473a-bffc-47e7-a80e-1d87aa423d65': { players: 20, reached: 12, medianTurns: 5 } };
      });
    const deps = { read, now: () => time };
    await expect(syncCardQualityPlay(env, deps)).rejects.toThrow();
    expect(await env.DB.prepare('SELECT cursor, lease_until FROM card_quality_play_sync WHERE singleton=1').first()).toEqual({ cursor: 0, lease_until: 0 });
    await expect(syncCardQualityPlay(env, deps)).resolves.toBe('ok');
    expect(await env.DB.prepare('SELECT players, reached, median_turns FROM card_quality_play WHERE card_id=100001').first()).toEqual({ players: 20, reached: 12, median_turns: 5 });
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_card_quality_play_sync_total{operation="run",outcome="error"} 1');
    expect(metrics).toContain('hearthroom_card_quality_play_sync_total{operation="run",outcome="ok"} 1');
    expect(metrics).toContain('hearthroom_card_quality_play_sync_duration_milliseconds_total{operation="run",outcome="error"} 15');
    expect(metrics).toContain('hearthroom_card_quality_play_sync_duration_milliseconds_total{operation="run",outcome="ok"} 23');
  });
});

it('keeps an in-flight page exclusive and rejects an obsolete hosted binding', async () => {
  const role = '3be5c7c3-8645-4278-b408-71036b51fda1';
  const replacement = '81dacf53-987c-4006-b631-dc512f7a0c05';
  await env.DB.prepare(`INSERT INTO cards (id, provider, source_role_id, author_num_id, author_name, status, registered_at, last_synced_at)
    VALUES (100001, 'arkolink', ?, 11, 'Fixture', 'approved', 1, 1)`).bind(role).run();
  let markEntered!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  let finishRead!: (snapshot: Record<string, { players: number; reached: number; medianTurns: number }>) => void;
  const response = new Promise<Parameters<typeof finishRead>[0]>(resolve => { finishRead = resolve; });
  const read = vi.fn(() => { markEntered(); return response; });
  const now = () => 1_000;
  const first = syncCardQualityPlay(env, { read, now });
  await entered;
  try {
    await expect(syncCardQualityPlay(env, { read, now })).resolves.toBe('busy');
    await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE id=100001').bind(replacement).run();
  } finally {
    finishRead({ [role]: { players: 20, reached: 19, medianTurns: 6 } });
    await first;
  }
  expect(read).toHaveBeenCalledOnce();
  expect(await env.DB.prepare('SELECT card_id FROM card_quality_play WHERE card_id=100001').first()).toBeNull();
  await syncCardQualityPlay(env, { now, read: async () => ({ [replacement]: { players: 0, reached: 0, medianTurns: null } }) });
  expect(await env.DB.prepare('SELECT players, reached, median_turns FROM card_quality_play WHERE card_id=100001').first()).toEqual({ players: 0, reached: 0, median_turns: 0 });
});

it('allows a later page to refresh when an earlier page cannot be read', async () => {
  await env.DB.prepare(`WITH RECURSIVE ids(id) AS (
      SELECT 100001 UNION ALL SELECT id+1 FROM ids WHERE id<100101
    )
    INSERT INTO cards (id, provider, source_role_id, author_num_id, author_name, status, registered_at, last_synced_at)
    SELECT id,'arkolink',printf('00000000-0000-4000-8000-%012d',id),11,'Fixture','approved',1,1 FROM ids`).run();
  const finalRole = '00000000-0000-4000-8000-000000100101';
  const read = vi.fn().mockRejectedValueOnce(new Error('unavailable page')).mockResolvedValueOnce({
    [finalRole]: { players: 20, reached: 10, medianTurns: 4.5 },
  });
  const deps = { read, now: () => 1_000 };
  await expect(syncCardQualityPlay(env, deps)).rejects.toThrow('unavailable page');
  expect(await env.DB.prepare('SELECT cursor FROM card_quality_play_sync WHERE singleton=1').first()).toEqual({ cursor: 100100 });
  await expect(syncCardQualityPlay(env, deps)).resolves.toBe('ok');
  expect(read).toHaveBeenLastCalledWith([finalRole]);
  expect(await env.DB.prepare('SELECT reached,median_turns FROM card_quality_play WHERE card_id=100101').first())
    .toEqual({ reached: 10, median_turns: 4.5 });
  expect(await env.DB.prepare('SELECT cursor FROM card_quality_play_sync WHERE singleton=1').first()).toEqual({ cursor: 0 });
});

it('renews verification for unchanged values only after a successful read', async () => {
  const role = '753c6dd4-772a-43f9-b16f-0aaa45dd721f';
  await env.DB.prepare(`INSERT INTO cards (id, provider, source_role_id, author_num_id, author_name, status, registered_at, last_synced_at)
    VALUES (100001, 'arkolink', ?, 11, 'Fixture', 'approved', 1, 1)`).bind(role).run();
  const read = vi.fn().mockResolvedValue({ [role]: { players: 20, reached: 6, medianTurns: 4 } });
  let now = 1_000;
  const deps = { read, now: () => now };
  const verified = () => env.DB.prepare('SELECT verified_at FROM card_quality_play WHERE card_id=100001').first('verified_at');
  await syncCardQualityPlay(env, deps);
  await expect(verified()).resolves.toBe(1_000);
  now = 2_000;
  await syncCardQualityPlay(env, deps);
  await expect(verified()).resolves.toBe(2_000);
  now = 3_000;
  read.mockRejectedValueOnce(new Error('upstream failure'));
  await expect(syncCardQualityPlay(env, deps)).rejects.toThrow('upstream failure');
  await expect(verified()).resolves.toBe(2_000);
});

it('captures day-seven results by seeking only the submitted page', async () => {
  const day = 86_400_000;
  const now = 20 * day;
  const publishedAt = now - 7 * day;
  const fixtures = [
    { id: 300001, role: 'eligible', version: 'v-eligible', players: 20, reached: 12 },
    { id: 300002, role: 'low-sample', version: 'v-low', players: 2, reached: 1 },
    { id: 300003, role: 'too-recent', version: 'v-recent', players: 20, reached: 8 },
    { id: 300004, role: 'blocked', version: 'v-blocked', players: 20, reached: 7 },
  ];
  const statements = fixtures.flatMap(({ id, role, version }) => [
    env.DB.prepare(`INSERT INTO hosting_versions
      (version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,submission_id,state,created_at,published_at)
      VALUES (?,?,'fixture',?,?,'arkolink',?,?,'approved',0,?)`)
      .bind(version, role, role, role, id, role, id === 300003 ? publishedAt + 1 : publishedAt),
    env.DB.prepare(`INSERT INTO cards (id,provider,source_role_id,author_num_id,author_name,status,registered_at,last_synced_at,approved_version_id)
      VALUES (?,'arkolink',?,11,'Fixture','approved',1,1,?)`).bind(id, role, version),
    env.DB.prepare(`INSERT INTO review_events(event_key,spec_version,at,action,to_state,actor_kind)
      VALUES ('first:'||?,1,0,'first_decision','approved','system')`).bind(role),
  ]);
  await env.DB.batch(statements);
  await env.DB.prepare('UPDATE cards SET public_blocked=1 WHERE id=300004').run();
  await env.DB.prepare(`WITH RECURSIVE fixture(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM fixture WHERE x<2400)
    INSERT INTO hosting_versions
      (version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at,published_at)
    SELECT 'v-other-'||x,'work-'||x,'fixture','op-other-'||x,'other-'||x,'arkolink',200000+x,'approved',0,?
    FROM fixture`).bind(publishedAt).run();
  await env.DB.prepare(`WITH RECURSIVE fixture(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM fixture WHERE x<2400)
    INSERT INTO cards(id,provider,source_role_id,author_num_id,author_name,status,registered_at,last_synced_at,approved_version_id)
    SELECT 200000+x,'arkolink','other-'||x,11,'Fixture','approved',1,1,'v-other-'||x FROM fixture`).run();
  await env.DB.prepare(`INSERT INTO review_events(event_key,spec_version,at,action,to_state,actor_kind)
    SELECT 'other:'||version_id,1,0,'first_decision','approved','system' FROM hosting_versions WHERE card_id BETWEEN 200001 AND 202400`).run();
  await env.DB.prepare('UPDATE card_quality_play_sync SET cursor=299999 WHERE singleton=1').run();
  await env.DB.prepare('ANALYZE').run();
  const plans: string[][] = [];
  let daySeven: { sql: string; values: unknown[] } | undefined;
  const rowReads: number[] = [];
  const database = new Proxy(env.DB, { get(target, key) {
    if (key === 'batch') return async (batch: D1PreparedStatement[]) => {
      if (daySeven) {
        const { sql, values } = daySeven;
        const plan = await target.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values).all<{ detail: string }>();
        plans.push(plan.results.map(row => row.detail));
      }
      const results = await target.batch(batch);
      rowReads.push(results[2].meta.rows_read);
      return results;
    };
    if (key === 'prepare') return (sql: string) => {
      if (!sql.startsWith('INSERT INTO review_publication_day7')) return target.prepare(sql);
      return { bind: (...values: unknown[]) => {
        daySeven = { sql, values };
        return target.prepare(sql).bind(...values);
      } };
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } }) as D1Database;
  await syncCardQualityPlay({ ...env, DB: database }, { now: () => now,
    read: async () => Object.fromEntries(fixtures.map(({ role, players, reached }) => [role, { players, reached, medianTurns: 5 }])),
  });
  const saved = await env.DB.prepare('SELECT version_id, observed_at, rate_percent FROM review_publication_day7 ORDER BY version_id').all();
  expect(saved.results).toEqual([
    { version_id: 'v-eligible', observed_at: now, rate_percent: 60 },
    { version_id: 'v-low', observed_at: now, rate_percent: null },
  ]);
  console.log('Quality day-seven reads and plan', rowReads, plans);
  expect(plans).toHaveLength(1);
  expect(rowReads[0]).toBeLessThan(100);
});
