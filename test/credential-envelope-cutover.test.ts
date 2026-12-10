import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { sealAuth } from '../src/account-auth';
import { PREVIOUS_PROVIDER_ID } from '../src/provider-alias';
import { resetDb } from './helpers';

const files = import.meta.glob<string>('../deploy/provider-envelope-ledger.sql', {query: '?raw', import: 'default', eager: true});
const operatorToken = '24'.repeat(32);
const context = {waitUntil() {}, passThroughOnException() {}} as unknown as ExecutionContext;
const authEnv = {...env, AUTH_KEYRING: JSON.stringify({
  active: 'qa', keys: {qa: btoa('z'.repeat(32))},
})};
const hash = async () => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(operatorToken))))
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
const setting = (key: string, value: unknown) =>
  env.DB.prepare('INSERT OR REPLACE INTO community_settings VALUES (?,?,?,?)')
    .bind(key, JSON.stringify(value), 'fixture', Date.now()).run();
const control = async (direction: 'forward' | 'rollback') =>
  env.DB.prepare('INSERT OR REPLACE INTO provider_envelope_control VALUES (1,?,?,?,?)')
    .bind('fixture-run', await hash(), direction, Date.now()+300_000).run();
const maintenance = (enabled: boolean) => setting('site_maintenance', {enabled, endsAt: Date.now() + 300_000});
const post = (token = operatorToken, bindings = authEnv) => worker.fetch(
  new Request('https://sukisuki.pro/internal/auth/provider-envelope', {method: 'POST', headers: {Authorization: 'Bearer ' + token}}),
  bindings, context,
);
const payloads = () => env.DB.prepare('SELECT external_id, payload FROM account_credentials ORDER BY external_id').all();

async function credential(externalId: string) {
  const generation = 'generation-' + externalId;
  const payload = await sealAuth(authEnv, `credential:${PREVIOUS_PROVIDER_ID}:${externalId}:${generation}`, {
    accessToken: 'access-fixture', refreshToken: 'refresh-fixture', clientId: 'client-fixture', expiresAt: 100,
  });
  await env.DB.prepare(`INSERT INTO account_credentials
    (provider,external_id,generation,payload,state,expires_at,refresh_started,updated_at,audience)
    VALUES (?,?,?,?,'active',100,NULL,1,'arkolink')`).bind(PREVIOUS_PROVIDER_ID, externalId, generation, payload).run();
}

beforeEach(async () => {
  await resetDb();
  const statements = files['../deploy/provider-envelope-ledger.sql'].split(';').map(statement => statement.trim()).filter(Boolean);
  await env.DB.batch([
    env.DB.prepare('DROP TABLE IF EXISTS provider_envelope_ledger'),
    env.DB.prepare('DROP TABLE IF EXISTS provider_envelope_batches'),
    env.DB.prepare('DROP TABLE IF EXISTS provider_envelope_control'),
    ...statements.map(statement => env.DB.prepare(statement)),
  ]);
  await credential('90001');
  await credential('90002');
  await control('forward');
  await setting('provider_cutover', true);
});

it('requires both the maintenance window and the scoped operator token', async () => {
  await maintenance(false);
  expect((await post()).status).toBe(409);
  await maintenance(true);
  expect((await post('a0'.repeat(32))).status).toBe(403);
  expect((await env.DB.prepare('SELECT count(*) AS n FROM provider_envelope_batches').first())?.n).toBe(0);
});

it('writes an exact rollback ledger for every changed payload and restores the original ciphertext', async () => {
  await maintenance(true);
  const before = (await payloads()).results;
  const forward = await post();
  expect(forward.status).toBe(200);
  expect(await forward.json()).toEqual({processed: 2, remaining: 0});
  expect(await env.DB.prepare("SELECT provider FROM account_auth_metrics WHERE operation='credential_envelope_forward'").first()).toEqual({provider:'site'});
  const after = (await payloads()).results;
  expect(after.every(row => JSON.parse(String(row.payload)).v === 2)).toBe(true);
  expect((await env.DB.prepare('SELECT count(*) AS n FROM provider_envelope_ledger').first())?.n).toBe(2);
  expect(await (await post()).json()).toEqual({processed: 0, remaining: 0});
  await control('rollback');
  expect(await (await post()).json()).toEqual({processed: 2, remaining: 0});
  expect((await payloads()).results).toEqual(before);
  expect((await env.DB.prepare('SELECT count(*) AS n FROM provider_envelope_ledger WHERE restored_batch IS NOT NULL').first())?.n).toBe(2);
});

it('rolls back the whole batch when a same-generation payload changed after selection', async () => {
  await maintenance(true);
  const before = (await payloads()).results;
  const bindings = {...authEnv, DB: {
    prepare: env.DB.prepare.bind(env.DB),
    withSession: env.DB.withSession.bind(env.DB),
    batch: async (statements: D1PreparedStatement[]) => {
      await env.DB.prepare("UPDATE account_credentials SET payload=? WHERE external_id='90002'")
        .bind(String(before[0].payload)).run();
      return env.DB.batch(statements);
    },
  } as unknown as D1Database};
  const response = await post(operatorToken, bindings);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({error: 'credential_envelope_conflict'});
  expect((await payloads()).results[0]).toEqual(before[0]);
  expect((await env.DB.prepare('SELECT count(*) AS n FROM provider_envelope_ledger').first())?.n).toBe(0);
  expect((await env.DB.prepare('SELECT count(*) AS n FROM provider_envelope_batches').first())?.n).toBe(0);
});
