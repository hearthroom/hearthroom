import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import worker from '../src/index';
import { resetDb } from './helpers';

it('classifies unhandled D1 errors without logging their message or cause', async () => {
  await resetDb();
  const error = new Error('D1 DB is overloaded: fixture card content and account details', {
    cause: new Error('fixture token and email'),
  });
  const db = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'withSession') return undefined;
      if (key === 'prepare') return (sql: string) => {
        if (sql.includes('FROM moderation_clock')) throw error;
        return target.prepare(sql);
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request('https://c.test/v1/tags'), { ...env, DB: db }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(500);
    expect(log.mock.calls).toEqual([['unhandled_error', { category: 'public_d1_overloaded' }]]);
  } finally {
    log.mockRestore();
  }
});
