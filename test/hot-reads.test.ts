import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { resetDb, role, makeMember } from './helpers';
import { upsertCard } from '../src/cards';
import { cardLink } from '../src/card-link';
import { commentCard } from '../src/comments';
import { needsFirstRegistration, weeklyUsageForMember } from '../src/quota';
import { notificationSummary } from '../src/community/routes';
import * as metrics from '../src/ops-metrics';

beforeEach(resetDb);

function trace() {
  const queries: string[] = [];
  const params = new Map<string,unknown[]>();
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql: string) => { queries.push(sql);
      const stmt=target.prepare(sql);
      return new Proxy(stmt,{get(s,k){
        if(k==='bind')return (...values:unknown[])=>{params.set(sql,values);return s.bind(...values);};
        const v=Reflect.get(s,k);
        return typeof v==='function'?v.bind(s):v;
      }}); };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  return { db, queries, plans: async () => Promise.all(queries.filter(sql => /^\s*(SELECT|WITH)/i.test(sql)).map(async sql =>
    (await env.DB.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...(params.get(sql)??[])).all<{detail:string}>()).results.map(r=>r.detail).join(' | '))) };
}

it('resolves a numbered public link once and still rejects a missing number', async () => {
  const {id}=await upsertCard(env.DB,role({roleId:'linked'}),1);
  const {db,queries}=trace();
  expect((await cardLink({...env,DB:db},id,'arkolink')).source?.roleId).toBe('linked');
  expect(queries).toHaveLength(1);
  await env.DB.prepare('DELETE FROM card_numbers WHERE num=?').bind(id).run();
  expect((await cardLink({...env,DB:db},id,'arkolink')).row).toBeNull();
});

it('checks social access without display aggregates or a second policy read', async () => {
  const {id}=await upsertCard(env.DB,role({roleId:'commentable'}),1,{status:'approved'});
  const {db,queries}=trace();
  expect((await commentCard({...env,DB:db},id)).id).toBe(id);
  expect(queries.filter(q=>q.includes('managed_work_access'))).toHaveLength(1);
  expect(queries.find(q=>q.includes('managed_work_access'))).toContain('FROM cards c');
  expect(queries.join(' ')).not.toMatch(/member_favorites|card_quality_lengths|AS honors/);
});

it('seeks only the requested source, registering authors and unread range', async () => {
  const member = await makeMember(11);
  const {db,plans}=trace();
  expect(await needsFirstRegistration(db,'arkolink','absent')).toBe(true);
  await weeklyUsageForMember(db,member,Date.now(),null);
  await notificationSummary({...env,DB:db},member,undefined,undefined);
  const plan=(await plans()).join('\n');
  expect(plan).not.toMatch(/SCAN (hosting_versions|r)\b/);
  expect(plan).toContain('idx_registrations_provider_author');
  expect(plan).toContain('notifications_unread');
});

it('reserves hot index entries for active claims and covers XP sums', async () => {
  const plan = async (sql:string) => (await env.DB.prepare('EXPLAIN QUERY PLAN '+sql).all<{detail:string}>()).results.map(r=>r.detail).join(' ');
  expect(await plan('SELECT claimed_at,claimed_by,flip_by FROM review_submissions WHERE claimed_by IS NOT NULL')).toContain('active_claims');
  expect(await plan("SELECT COALESCE(SUM(points),0) FROM community_xp WHERE discord_id='fixture'")).toContain('COVERING INDEX');
});

it('serves a fresh backlog sample without recalculating and falls back after expiry', async () => {
  const now=Date.now();
  await metrics.refreshRewardBacklog(env.DB,now);
  const {db,queries}=trace();
  expect(await metrics.rewardBacklogSample(db,now+299999)).toEqual({total:0,overdue:0});
  expect(queries).toHaveLength(1);
  await metrics.rewardBacklogSample(db,now+300001);
  expect(queries).toHaveLength(3);
});

it('does not treat a private policy with a null work key as a legacy public card', async () => {
  const {id}=await upsertCard(env.DB,role({roleId:'incomplete'}),1,{status:'approved'});
  await env.DB.prepare(`INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction)
    VALUES(NULL,'arkolink','incomplete','private',1,'none')`).run();
  await expect(commentCard(env,id)).rejects.toThrow('card not found');
});
