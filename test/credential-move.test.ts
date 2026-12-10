import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetDb } from './helpers';
import { moveCredentialAudience, openAuth, sealAuth } from '../src/account-auth';
import { CREDENTIAL_MOVE_CRON, runCredentialMove } from '../src/credential-move';
import worker from '../src/index';

// The batch moves stored sign-ins to the Arkolink audience ahead of natural refresh.
// It must never sign anyone out: every failure leaves the row as it was for natural
// refresh to handle, and anything that hints at lost sign-ins stops the whole batch.
const PREVIOUS_ISSUER = 'https://api.previous-provider.test';
const ARKOLINK = 'https://api.arkolink.com';
const FIXED = 'hearthroom-fixed-client';
const NOW = 1_800_000_000_000;
const OLD = NOW - 60 * 60_000;
const batchEnv = (extra: Record<string, string> = {}) => ({ ...env,
  AUTH_KEYRING: JSON.stringify({ active: 'test', keys: { test: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } }),
  ARKOLINK_API_BASE: ARKOLINK, ARKOLINK_CLIENT_ID: FIXED, CREDENTIAL_AUDIENCE_TARGET: 'arkolink', ...extra }) as any;

async function credential(id: number, updatedAt: number, options: { clientId?: string; audience?: string; state?: string; claimed?: number; expiresAt?: number } = {}) {
  const generation = `gen-${String(id).padStart(4, '0')}`;
  // Idle sign-ins: the access token has expired, so nobody is using this credential right now.
  const pair = { accessToken: `access-${id}`, refreshToken: `refresh-${id}`, clientId: options.clientId ?? FIXED, expiresAt: options.expiresAt ?? NOW - 1000 };
  await env.DB.prepare(`INSERT INTO account_credentials(provider,external_id,generation,payload,state,expires_at,refresh_started,updated_at,audience)
    VALUES('arkolink',?,?,?,?,?,?,?,?)`).bind(String(id), generation, await sealAuth(batchEnv(), `credential:arkolink:${id}:${generation}`, pair),
    options.state ?? 'active', pair.expiresAt, options.claimed ?? null, updatedAt, options.audience ?? 'harbor').run();
}
const row = (id: number) => env.DB.prepare("SELECT * FROM account_credentials WHERE provider='arkolink' AND external_id=?").bind(String(id)).first<any>();
async function configure(value: Record<string, unknown>) {
  await env.DB.prepare("INSERT INTO community_settings(key,value,updated_by,updated_at) VALUES('credential_audience_batch',?,'test',0) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .bind(JSON.stringify(value)).run();
}
const config = () => env.DB.prepare("SELECT value FROM community_settings WHERE key='credential_audience_batch'").first<{ value: string }>().then(r => r && JSON.parse(r.value));
const state = () => env.DB.prepare("SELECT value FROM community_settings WHERE key='credential_audience_batch_state'").first<{ value: string }>().then(r => r && JSON.parse(r.value));

type Answer = (refreshToken: string) => Response | Promise<Response>;
function provider(answer: Answer = (token) => Response.json({ access_token: `new-${token}`, refresh_token: `next-${token}`, expires_in: 3600 })) {
  const calls: Array<{ host: string; resource: string | null; token: string | null }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/revoke') return new Response('');
    if (url.pathname !== '/oauth/token') throw new Error('unexpected upstream ' + url);
    const body = new URLSearchParams(String(init?.body));
    calls.push({ host: url.origin, resource: body.get('resource'), token: body.get('refresh_token') });
    return answer(body.get('refresh_token') ?? '');
  });
  return calls;
}

beforeEach(async () => { await resetDb(); });
afterEach(() => vi.restoreAllMocks());

it('does nothing until the batch is configured and enabled', async () => {
  const calls = provider();
  await credential(1, OLD);
  expect(await runCredentialMove(batchEnv(), NOW)).toBeNull();
  await configure({ enabled: false, perRun: 50, concurrency: 1, budget: 50 });
  expect(await runCredentialMove(batchEnv(), NOW)).toBeNull();
  expect(calls).toEqual([]);
  expect((await row(1)).audience).toBe('harbor');
});

it('waits while the site still uses another target audience', async () => {
  const calls = provider();
  await credential(1, OLD);
  await configure({ enabled: true, perRun: 50, concurrency: 1, budget: 50 });
  await runCredentialMove(batchEnv({ CREDENTIAL_AUDIENCE_TARGET: 'harbor' }), NOW);
  expect(calls).toEqual([]);
});

it('holds the batch until the configured issuer is Arkolink', async () => {
  const calls = provider();
  await credential(1, OLD);
  await configure({ enabled: true, perRun: 50, concurrency: 1, budget: 50 });
  expect(await runCredentialMove(batchEnv({ ARKOLINK_API_BASE: PREVIOUS_ISSUER }), NOW)).toMatchObject({ outcomes: {} });
  expect(calls).toEqual([]);
  expect(await row(1)).toMatchObject({ audience: 'harbor', state: 'active', refresh_started: null });
});

it('moves the oldest sign-ins first at the configured rate and stops at the budget', async () => {
  const calls = provider();
  for (let id = 1; id <= 5; id++) await credential(id, OLD + id);
  await configure({ enabled: true, perRun: 2, concurrency: 1, budget: 3 });
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ moved: 2 });
  expect(calls.map(c => [c.host, c.resource, c.token])).toEqual([
    [ARKOLINK, ARKOLINK + '/open/v1', 'refresh-1'], [ARKOLINK, ARKOLINK + '/open/v1', 'refresh-2']]);
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ moved: 1 });
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({});
  const moved = await row(1);
  expect(moved).toMatchObject({ audience: 'arkolink', state: 'active', refresh_started: null });
  const pair = await openAuth<any>(batchEnv(), `credential:arkolink:1:${moved.generation}`, moved.payload);
  expect(pair).toMatchObject({ accessToken: 'new-refresh-1', refreshToken: 'next-refresh-1', clientId: FIXED });
  expect((await row(4)).audience).toBe('harbor');
  expect(await state()).toMatchObject({ processed: 3 });
});

it('skips claimed, in-use, recently updated, moved and other-client sign-ins without blocking the queue', async () => {
  const calls = provider();
  await credential(1, OLD + 1, { clientId: 'old-dynamic-client' });
  await credential(2, OLD + 2, { claimed: NOW - 1000 });
  await credential(3, OLD + 3, { audience: 'arkolink' });
  await credential(4, NOW - 60_000);
  await credential(5, OLD + 5, { state: 'uncertain' });
  // A valid access token means the player is using it; natural refresh moves them later.
  await credential(7, OLD + 4, { expiresAt: NOW + 600_000 });
  await credential(6, OLD + 6);
  await configure({ enabled: true, perRun: 2, concurrency: 1, budget: 50 });
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ other_client: 1, moved: 1 });
  expect(calls.map(c => c.token)).toEqual(['refresh-6']);
  // The other-client row is passed over, not retried at the head of every run: the next
  // run reaches the end of the table, and only the pass after that meets it again.
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({});
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ other_client: 1 });
  expect((await row(1)).audience).toBe('harbor');
});

it('leaves a refused sign-in exactly as it was', async () => {
  provider(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await credential(1, OLD);
  const before = await row(1);
  await configure({ enabled: true, perRun: 50, concurrency: 1, budget: 50 });
  const run = await runCredentialMove(batchEnv(), NOW);
  expect(run?.outcomes).toEqual({ invalid_grant: 1 });
  expect(await row(1)).toEqual(before);
  // One refusal out of one is over 2%: the batch pauses itself.
  expect(run?.paused).toBe('failure_rate');
  expect((await config()).enabled).toBe(false);
});

it('pauses on a refusal rate above 2% and keeps every row', async () => {
  let n = 0;
  provider((token) => ++n === 3 ? Response.json({ error: 'invalid_client' }, { status: 401 }) : Response.json({ access_token: `a-${token}`, refresh_token: `r-${token}`, expires_in: 3600 }));
  for (let id = 1; id <= 10; id++) await credential(id, OLD + id);
  await configure({ enabled: true, perRun: 10, concurrency: 2, budget: 50 });
  const run = await runCredentialMove(batchEnv(), NOW);
  expect(run?.outcomes).toEqual({ moved: 9, client_error: 1 });
  expect(run?.paused).toBe('failure_rate');
  expect(await config()).toMatchObject({ enabled: false, perRun: 10, concurrency: 2, budget: 50 });
  const rows = (await env.DB.prepare("SELECT audience, state, refresh_started FROM account_credentials").all<any>()).results;
  expect(rows.filter(r => r.state === 'active' && r.refresh_started === null)).toHaveLength(10);
});

it('stops at the first move that got no answer', async () => {
  const calls = provider((token) => { if (token === 'refresh-2') throw new TypeError('network unavailable'); return Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }); });
  for (let id = 1; id <= 4; id++) await credential(id, OLD + id);
  await configure({ enabled: true, perRun: 4, concurrency: 1, budget: 50 });
  const run = await runCredentialMove(batchEnv(), NOW);
  expect(run).toEqual({ outcomes: { moved: 1, ambiguous: 1 }, paused: 'ambiguous' });
  expect(calls.map(c => c.token)).toEqual(['refresh-1', 'refresh-2']);
  // The row is released, never deleted or marked uncertain by the batch.
  expect(await row(2)).toMatchObject({ state: 'active', audience: 'harbor', refresh_started: null });
  expect(await state()).toMatchObject({ paused: 'ambiguous' });
  expect(await runCredentialMove(batchEnv(), NOW)).toBeNull();
});

it('treats a gateway error as a move that may have happened and stops', async () => {
  provider((token) => token === 'refresh-2' ? new Response('bad gateway', { status: 502 }) : Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }));
  for (let id = 1; id <= 3; id++) await credential(id, OLD + id);
  await configure({ enabled: true, perRun: 3, concurrency: 1, budget: 50 });
  expect(await runCredentialMove(batchEnv(), NOW)).toEqual({ outcomes: { moved: 1, ambiguous: 1 }, paused: 'ambiguous' });
  expect(await row(2)).toMatchObject({ state: 'active', audience: 'harbor', refresh_started: null });
});

it('stops taking rows at the run deadline and resumes where it stopped', async () => {
  const calls = provider();
  for (let id = 1; id <= 3; id++) await credential(id, OLD + id);
  await configure({ enabled: true, perRun: 3, concurrency: 1, budget: 50 });
  expect((await runCredentialMove(batchEnv(), NOW, 0))?.outcomes).toEqual({});
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ moved: 3 });
  expect(calls.map(c => c.token)).toEqual(['refresh-1', 'refresh-2', 'refresh-3']);
});

it('keeps going when natural refresh leaves sign-ins stuck mid-refresh', async () => {
  // A player's own refresh that dies halfway leaves a claim behind; that happens a few times a
  // day without the batch and is no sign that the batch was cut off.
  provider();
  await credential(1, OLD + 1);
  await credential(2, OLD + 2);
  await credential(8, OLD, { claimed: NOW - 120_000 });
  await configure({ enabled: true, perRun: 1, concurrency: 1, budget: 50 });
  expect((await runCredentialMove(batchEnv(), NOW))?.paused).toBeUndefined();
  await credential(9, OLD, { claimed: NOW - 60_000 });
  expect(await runCredentialMove(batchEnv(), NOW)).toEqual({ outcomes: { moved: 1 } });
});

it('marks each run while it works and stops after a run that was cut off', async () => {
  let during: any;
  const calls = provider(async (token) => {
    during = await state();
    return Response.json({ access_token: `a-${token}`, refresh_token: `r-${token}`, expires_in: 3600 });
  });
  await credential(1, OLD + 1);
  await credential(2, OLD + 2);
  await configure({ enabled: true, perRun: 1, concurrency: 1, budget: 50 });
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ moved: 1 });
  expect(during.running).toBe(NOW);
  expect((await state()).running).toBeUndefined();

  // A run that never finished leaves its mark: the next run stops before touching anything.
  await env.DB.prepare("UPDATE community_settings SET value=json_set(value,'$.running',?) WHERE key='credential_audience_batch_state'").bind(NOW).run();
  expect(await runCredentialMove(batchEnv(), NOW + 120_000)).toEqual({ outcomes: {}, paused: 'interrupted' });
  expect(calls).toHaveLength(1);
  expect((await config()).enabled).toBe(false);
  expect(await state()).toMatchObject({ paused: 'interrupted' });
  expect((await state()).running).toBeUndefined();

  // Switching it back on starts clean.
  await configure({ enabled: true, perRun: 1, concurrency: 1, budget: 50 });
  expect((await runCredentialMove(batchEnv(), NOW + 240_000))?.outcomes).toEqual({ moved: 1 });
});

it('records which step of a run failed and still stops the next run', async () => {
  provider();
  await credential(1, OLD);
  await configure({ enabled: true, perRun: 1, concurrency: 1, budget: 50 });
  const failing = batchEnv();
  const prepare = env.DB.prepare.bind(env.DB);
  // The row query fails after the run has marked itself as working.
  failing.DB = { ...env.DB, prepare: (sql: string) => {
    if (sql.includes('SELECT * FROM account_credentials')) throw new Error('D1 unavailable');
    return prepare(sql);
  } };
  await expect(runCredentialMove(failing, NOW)).rejects.toThrow('D1 unavailable');
  const errors = await env.DB.prepare("SELECT outcome, value FROM account_auth_metrics WHERE operation='audience_batch_error'").all<{ outcome: string; value: number }>();
  expect(errors.results).toEqual([{ outcome: 'select', value: 1 }]);
  // A failed run is treated like one that was cut off: nothing moved, and the next run pauses.
  expect((await row(1)).audience).toBe('harbor');
  expect(await runCredentialMove(batchEnv(), NOW + 120_000)).toEqual({ outcomes: {}, paused: 'interrupted' });
});

it('does not mark a run that has nothing left in its budget', async () => {
  provider();
  await credential(1, OLD);
  await configure({ enabled: true, perRun: 1, concurrency: 1, budget: 1 });
  await runCredentialMove(batchEnv(), NOW);
  await runCredentialMove(batchEnv(), NOW + 120_000);
  expect((await state()).running).toBeUndefined();
  expect((await state()).paused).toBeUndefined();
});

it('pauses when a moved sign-in turns uncertain or natural refresh starts denying', async () => {
  provider();
  await credential(1, OLD + 1);
  await credential(2, OLD + 2);
  await credential(8, OLD, { audience: 'arkolink', state: 'uncertain' });
  await configure({ enabled: true, perRun: 1, concurrency: 1, budget: 50 });
  // Uncertain rows from before the batch was enabled do not stop it.
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ moved: 1 });
  await credential(9, OLD, { audience: 'arkolink', state: 'uncertain' });
  expect((await runCredentialMove(batchEnv(), NOW))?.paused).toBe('moved_uncertain');

  await env.DB.prepare("DELETE FROM account_credentials WHERE external_id IN ('8','9')").run();
  await configure({ enabled: true, perRun: 50, concurrency: 1, budget: 50 });
  await env.DB.prepare("INSERT INTO account_auth_metrics(operation,provider,outcome,value) VALUES('refresh','arkolink','denied',4) ON CONFLICT DO UPDATE SET value=4").run();
  expect((await runCredentialMove(batchEnv(), NOW))?.paused).toBeUndefined();
  await env.DB.prepare("UPDATE account_auth_metrics SET value=5 WHERE operation='refresh' AND provider='arkolink' AND outcome='denied'").run();
  expect((await runCredentialMove(batchEnv(), NOW))?.paused).toBe('refresh_denied');
  expect((await config()).enabled).toBe(false);
});

it('skips a sign-in that natural refresh claimed after the batch picked it', async () => {
  const calls = provider();
  await credential(1, OLD);
  const picked = await row(1);
  await env.DB.prepare("UPDATE account_credentials SET refresh_started=? WHERE external_id='1'").bind(NOW).run();
  expect(await moveCredentialAudience(batchEnv(), picked)).toBe('busy');
  expect(calls).toEqual([]);
  expect(await row(1)).toMatchObject({ refresh_started: NOW, audience: 'harbor' });
});

it('runs on its own schedule and not on the shared minute schedule', async () => {
  const calls = provider();
  await credential(1, OLD);
  await configure({ enabled: true, perRun: 50, concurrency: 1, budget: 50 });
  const tick = async (cron: string) => {
    const pending: Promise<unknown>[] = [];
    await worker.scheduled({ cron, scheduledTime: NOW, noRetry() {} } as ScheduledController, batchEnv(),
      { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext);
    await Promise.allSettled(pending);
  };
  await tick('* * * * *');
  expect(calls.filter(c => c.host === ARKOLINK)).toEqual([]);
  await tick(CREDENTIAL_MOVE_CRON);
  expect((await row(1)).audience).toBe('arkolink');
});

it('skips sign-ins whose refresh token has already lapsed', async () => {
  // Refresh tokens last 30 days from the last refresh; older rows can only be refused.
  const calls = provider();
  await credential(1, NOW - 31 * 86_400_000);
  await credential(2, NOW - 29.5 * 86_400_000);
  await credential(3, NOW - 10 * 86_400_000);
  await configure({ enabled: true, perRun: 50, concurrency: 1, budget: 50 });
  expect((await runCredentialMove(batchEnv(), NOW))?.outcomes).toEqual({ moved: 1 });
  expect(calls.map(c => c.token)).toEqual(['refresh-3']);
});
