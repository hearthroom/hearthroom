import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { requireNumericCardSchema } from '../scripts/card-cutover.mjs';

it('blocks deployment on the legacy database and accepts the numeric schema', async () => {
  const schema = async () => [await env.DB.prepare("SELECT type FROM pragma_table_info('cards') WHERE name='id'").all()];
  await env.DB.prepare('ALTER TABLE cards RENAME TO cards_gate_fixture').run();
  await env.DB.prepare('CREATE TABLE cards (id TEXT PRIMARY KEY)').run();
  try {
    const legacy = await schema();
    expect(() => requireNumericCardSchema(legacy)).toThrow(/legacy-compatible cutover/);
  } finally {
    await env.DB.prepare('DROP TABLE cards').run();
    await env.DB.prepare('ALTER TABLE cards_gate_fixture RENAME TO cards').run();
  }
  const migrated = await schema();
  expect(() => requireNumericCardSchema(migrated)).not.toThrow();
});
