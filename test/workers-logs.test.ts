import { opsMetrics } from '../src/ops-metrics';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import worker from '../src/index';
import { resetDb } from './helpers';

function failQuery(fragment: string, error: Error) {
  return new Proxy(env.DB, {
    get(target, key) {
      if (key === 'withSession') return undefined;
      if (key === 'prepare') return (sql: string) => {
        if (sql.includes(fragment)) throw error;
        return target.prepare(sql);
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

it('retains D1 diagnostics even without a code and hides inputs and causes', async () => {
  await resetDb();
  const error = new Error('D1 DB is overloaded: fixture card content and account details', {
    cause: new Error('fixture token and email'),
  });
  const db = failQuery('FROM moderation_clock', error);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request('https://c.test/v1/tags'), { ...env, DB: db }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(503);
    expect(log.mock.calls).toEqual([['unhandled_error', { category: 'public_d1_overloaded', d1Message: 'is overloaded ?' }]]);
  } finally {
    log.mockRestore();
  }
});

it('keeps diagnostic wording beside the D1 code without SQL or data', async () => {
  await resetDb();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    for (const [message, entry] of [
      ['D1_ERROR: UNIQUE constraint failed: members.fixture_handle: SQLITE_CONSTRAINT', { category: 'public_d1_other', d1Code: 'SQLITE_CONSTRAINT', d1Message: 'UNIQUE constraint failed ?' }],
      ['D1_ERROR: fixture_reason: SQLITE_FIXTURE (7999)', { category: 'public_d1_other', d1Code: 'D1_ERROR', d1Message: '?' }],
      ['fixture_app_bug SQLITE_ERROR (7429)', { category: 'public_other' }],
    ] as const) {
      log.mockClear();
      const ctx = createExecutionContext();
      const db = failQuery('FROM moderation_clock', new Error(message, { cause: new Error('SELECT fixture_sql') }));
      const response = await worker.fetch(new Request('https://c.test/v1/tags'), { ...env, DB: db }, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal error' });
      expect(log.mock.calls).toEqual([['unhandled_error', entry]]);
      expect(JSON.stringify(log.mock.calls)).not.toContain('fixture');
    }
  } finally {
    log.mockRestore();
  }
});

it.each([
  ['D1_ERROR: database admission failed (7429)', 'd1_overloaded'],
  ['D1_ERROR: operation timed out', 'd1_timeout'],
  ['D1_ERROR: no such column: private_sql: SQLITE_ERROR', 'd1_other'],
  ['Upstream timed out', 'other'],
])('records a bounded route and reason on failure without leaking inputs (%s)', async (message, reason) => {
  await resetDb();
  const points: AnalyticsEngineDataPoint[] = [];
  const db = failQuery('approved_hosted_role_id', new Error(message + ' fixture-private'));
  const route = '/internal/workshop/default-attach-access';
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request('https://c.test' + route + '?roleId=fixture-private&accountNumId=123', {
    headers: { 'X-Hosting-Key': 'fixture-key' },
  }), { ...env, DB: db, HOSTING_SERVICE_KEY: 'fixture-key', ANALYTICS_ENABLED: 'true',
    EVENTS: {writeDataPoint: point => points.push(point!)} }, ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(reason === 'other' || reason === 'd1_other' ? 500 : 503);
  expect(points[0].blobs?.[2]).toBe(route);
  expect(points[0].blobs?.[13]).toBe(reason === 'other' ? '' : reason);
  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain(`hearthroom_route_5xx_total{route="${route}",outcome="${reason}"} 1\n`);
  expect(metrics + JSON.stringify(points)).not.toContain('fixture-private');
});

it('keeps the auth 503 response while reporting the underlying D1 failure', async () => {
  await resetDb();
  const origin = 'https://hearthroom.club';
  const points: AnalyticsEngineDataPoint[] = [];
  const ctx = createExecutionContext();
  const db = failQuery('FROM account_route_logouts', new Error('D1_ERROR: admission failed (7429)'));
  const res = await worker.fetch(new Request(origin + '/v1/auth/start', {
    method: 'POST', body: JSON.stringify({provider: 'arkolink'}),
    headers: {Origin: origin, Cookie: '__Host-hr-session=fixture', 'Content-Type': 'application/json', 'X-Hearthroom-Request': '1'},
  }), { ...env, DB: db, AUTH_ENABLED: 'true', AUTH_ALLOWED_ORIGINS: origin,
    AUTH_KEYRING: JSON.stringify({ active: 'test', keys: { test: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } }),
    ANALYTICS_ENABLED: 'true', EVENTS: {writeDataPoint: point => points.push(point!)} }, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({error: 'auth_provider_unavailable'});
  expect(points[0].blobs?.[13]).toBe('d1_overloaded');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_route_5xx_total{route="/v1/auth/start",outcome="d1_overloaded"} 1\n');
});

it('counts a failed session pre-check by template without emitting analytics before QA exclusion', async () => {
  await resetDb();
  const ctx = createExecutionContext();
  const writeDataPoint = vi.fn();
  const db = failQuery('qa_session_exclusion', new Error('D1_ERROR: DB timed out'));
  const res = await worker.fetch(new Request('https://c.test/v1/me/conversations', {
    headers: {Cookie: '__Host-hr-session=fixture', Authorization: 'Bearer fixture'},
  }), {...env, DB: db, AUTH_ENABLED: 'true', AUTH_ALLOWED_ORIGINS: 'https://c.test',
    ANALYTICS_ENABLED: 'true', EVENTS: {writeDataPoint}}, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(503);
  expect(writeDataPoint).not.toHaveBeenCalled();
  expect(await opsMetrics(env.DB)).toContain('hearthroom_route_5xx_total{route="/v1/me/conversations",outcome="d1_timeout"} 1\n');
});
