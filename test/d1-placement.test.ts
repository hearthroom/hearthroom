import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import worker from '../src/index';
import { resetDb } from './helpers';

function withPlacement(placement: Partial<D1Meta>) {
  return new Proxy(env.DB, {
    get(db, property) {
      if (property === 'withSession') return (constraint: string) => {
        const session = db.withSession(constraint);
        return new Proxy(session, {
          get(handle, operation) {
            if (operation === 'prepare') return (sql: string) => {
              const statement = handle.prepare(sql);
              if (sql !== 'SELECT revision FROM moderation_clock WHERE id=1') return statement;
              return new Proxy(statement, {
                get(target, method) {
                  if (method === 'all') return async () => {
                    const result = await target.all();
                    return { ...result, meta: { ...result.meta, ...placement, ignored: 'fixture_only' } };
                  };
                  const value = Reflect.get(target, method);
                  return typeof value === 'function' ? value.bind(target) : value;
                },
              });
            };
            const value = Reflect.get(handle, operation);
            return typeof value === 'function' ? value.bind(handle) : value;
          },
        });
      };
      const value = Reflect.get(db, property);
      return typeof value === 'function' ? value.bind(db) : value;
    },
  });
}

async function request(path: string, db: D1Database) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request('https://placement.test'+path), { ...env, DB: db }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

it('emits only the D1 placement fields from an eligible public list read', async () => {
  await resetDb();
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    const db = withPlacement({ served_by_region: 'APAC', served_by_primary: false });
    expect((await request('/v1/cards?zone=zh',db)).status).toBe(200);
    expect(log.mock.calls).toEqual([[{ served_by_region: 'APAC', served_by_primary: false }]]);
    log.mockClear();
    expect((await request('/v1/tags?zone=zh',db)).status).toBe(200);
    expect((await request('/v1/cards?zone=zh',withPlacement({ served_by_region: 'invalid fixture', served_by_primary: true }))).status).toBe(200);
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
