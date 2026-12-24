import { createExecutionContext, env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { upsertCard } from '../src/cards';
import { resetDb, role } from './helpers';

const ask = (query: string, key = 'fixture-key') => worker.fetch(
  new Request(`https://c.test/internal/cards/restricted?${query}`, { headers: { 'X-Hosting-Key': key } }),
  { ...env, HOSTING_SERVICE_KEY: 'fixture-key' }, createExecutionContext(),
);

beforeEach(resetDb);

it.each([
  ['approved', 'R', { restricted: true }],
  ['approved', 'PG15', { restricted: false }],
  // Listed before the questionnaire: known not to be an adult card, only not which level.
  ['approved', null, { restricted: false }],
  ['unlisted', 'R', null],
  ['pending', 'G', null],
])('answers for a %s card rated %s', async (status, rating, expected) => {
  const { id } = await upsertCard(env.DB, role({ roleId: 'fixture-source' }), 1);
  await env.DB.prepare("UPDATE cards SET status=?, rating=?, approved_hosted_role_id='fixture-hosted' WHERE id=?").bind(status, rating, id).run();
  for (const roleId of ['fixture-source', 'fixture-hosted']) {
    const response = await ask(`roleId=${roleId}`);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    if (!expected) {
      expect(response.status).toBe(404);
      continue;
    }
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ roleId, ...expected });
  }
});

it('answers only the provider, and only about a known card', async () => {
  const { id } = await upsertCard(env.DB, role({ roleId: 'fixture-source' }), 1);
  await env.DB.prepare("UPDATE cards SET status='approved', rating='R' WHERE id=?").bind(id).run();
  expect((await ask('roleId=fixture-source', 'wrong')).status).not.toBe(200);
  expect((await ask('roleId=fixture-missing')).status).toBe(404);
  expect((await ask('')).status).toBe(404);
});
