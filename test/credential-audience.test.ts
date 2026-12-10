import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { upstream } from '../src/upstream';
import { resetDb } from './helpers';
import { openAuth, sealAuth } from '../src/account-auth';

// A saved legacy grant keeps its client and moves to the current audience on refresh.
const origin = 'https://hearthroom.club';
const PREVIOUS_ISSUER = 'https://api.previous-provider.test';
const ARKOLINK = 'https://api.arkolink.com';
const FIXED = 'hearthroom-fixed-client';
let cookies: Record<string, string> = {};
let envOverride: Record<string, string> = {};
const authEnv = () => ({ ...env, AUTH_ENABLED: 'true', AUTH_SILENT_ENABLED: 'true', AUTH_ALLOWED_ORIGINS: origin,
  AUTH_KEYRING: JSON.stringify({ active: 'test', keys: { test: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } }),
  ARKOLINK_CLIENT_ID: FIXED,
  AUTH_METRICS_SECRET: 'test-auth-metrics-secret', ...envOverride }) as any;
const context = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
async function request(path: string, body?: unknown) {
  const response = await worker.fetch(new Request(`${origin}/v1/auth/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '), 'X-Hearthroom-Request': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), authEnv(), context);
  for (const c of response.headers.getSetCookie()) {
    const pair = c.split(';')[0]; const eq = pair.indexOf('='); cookies[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return response;
}

type Refusal = (host: string, grant: string | null) => Response | undefined;
function provider(refuse: Refusal = () => undefined, revokeHosts: string[] = []) {
  let serial = 0;
  vi.spyOn(upstream, 'fetchMe').mockResolvedValue({ accountNumId: 22, nickName: 'Test account', avatar: '' } as any);
  vi.spyOn(upstream, 'fetchMyRoles').mockResolvedValue({ items: [], hasNext: false } as any);
  const calls: Array<{ host: string; resource: string | null; grant: string | null; client: string | null }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/register') return Response.json({ client_id: 'registered-client' });
    if (url.pathname === '/oauth/revoke') {
      revokeHosts.push(url.origin);
      return new Response('');
    }
    if (url.pathname.endsWith('/open/v1/me/referral')) return Response.json({ registeredAt: new Date().toISOString() });
    if (url.pathname !== '/oauth/token') throw new Error('unexpected upstream ' + url);
    const body = new URLSearchParams(String(init?.body));
    calls.push({ host: url.origin, resource: body.get('resource'), grant: body.get('grant_type'), client: body.get('client_id') });
    const refused = refuse(url.origin, body.get('grant_type'));
    if (refused) return refused;
    return Response.json({ access_token: `access-${++serial}`, refresh_token: `refresh-${serial}`, expires_in: 3600 });
  });
  return calls;
}
const invalidGrant = () => Response.json({ error: 'invalid_grant' }, { status: 400 });

async function signIn() {
  const start = await request('start', { provider: 'arkolink', returnTo: '/me' });
  const state = new URL((await start.json() as any).url).searchParams.get('state');
  const done = await request('complete', { code: '22', state });
  expect(done.status).toBe(200);
}
async function expire() {
  const row = await env.DB.prepare("SELECT * FROM account_credentials WHERE provider='arkolink'").first<any>();
  const purpose = `credential:arkolink:${row.external_id}:${row.generation}`;
  const pair = await openAuth<any>(authEnv(), purpose, row.payload);
  pair.expiresAt = 0;
  await env.DB.prepare('UPDATE account_credentials SET expires_at=0,payload=? WHERE generation=?').bind(await sealAuth(authEnv(), purpose, pair), row.generation).run();
}
const stored = () => env.DB.prepare("SELECT audience, state FROM account_credentials WHERE provider='arkolink'").first<{ audience: string; state: string }>();
const refreshes = (calls: ReturnType<typeof provider>) => calls.filter(c => c.grant === 'refresh_token').map(c => [c.host, c.resource]);

function cutOver() {
  envOverride.ARKOLINK_API_BASE = ARKOLINK;
}

async function refreshMetrics() {
  const response = await worker.fetch(new Request(origin + '/internal/auth/metrics', {
    headers: { Authorization: 'Bearer test-auth-metrics-secret' },
  }), authEnv(), context);
  expect(response.status).toBe(200);
  return (await response.text()).split('\n').filter(line => line.startsWith('hearthroom_oauth_refresh_upstream_total{')).sort();
}

beforeEach(async () => { await resetDb(); cookies = {}; envOverride = {}; });
afterEach(() => vi.restoreAllMocks());

it('renews an old sign-in with its saved client and keeps the browser session after issuer cutover', async () => {
  const calls = provider();
  await signIn();
  const session = cookies['__Host-hr-session'];
  expect(session).toBeTruthy();
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
  cutOver();
  envOverride.ARKOLINK_CLIENT_ID = 'renamed-fixed-client';
  envOverride.PREVIOUS_PROVIDER_API_ORIGIN = '';
  for (let run = 0; run < 2; run++) {
    await expire();
    expect((await request('token', { provider: 'arkolink' })).status).toBe(200);
    expect(await stored()).toEqual({ audience: 'arkolink', state: 'active' });
    expect(cookies['__Host-hr-session']).toBe(session);
  }
  expect(refreshes(calls)).toEqual(Array.from({ length: 2 }, () => [ARKOLINK, ARKOLINK + '/open/v1']));
  expect(calls.filter(call => call.grant === 'refresh_token').map(call => call.client)).toEqual([FIXED, FIXED]);
  expect(await refreshMetrics()).toEqual([
    'hearthroom_oauth_refresh_upstream_total{target="arkolink",audience="arkolink",result="success"} 1',
    'hearthroom_oauth_refresh_upstream_total{target="arkolink",audience="previous",result="success"} 1',
  ]);
});

it('stops retrying a refused legacy grant after cutover even when a previous origin is configured', async () => {
  const calls = provider((host, grant) => host === ARKOLINK && grant === 'refresh_token' ? invalidGrant() : undefined);
  await signIn();
  cutOver();
  await expire();
  for (let run = 0; run < 2; run++) {
    const response = await request('token', { provider: 'arkolink' });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'auth_reauthorization_required' });
  }
  expect(refreshes(calls)).toEqual([[ARKOLINK, ARKOLINK + '/open/v1']]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'uncertain' });
  expect(await refreshMetrics()).toEqual([
    'hearthroom_oauth_refresh_upstream_total{target="arkolink",audience="previous",result="invalid_grant"} 1',
  ]);
});

it('revokes an unrenewed legacy grant at Arkolink after issuer cutover', async () => {
  const hosts: string[] = [];
  provider(undefined, hosts);
  await signIn();
  cutOver();
  envOverride.PREVIOUS_PROVIDER_API_ORIGIN = '';
  const response = await request('disconnect', { provider: 'arkolink' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, pending: false });
  expect(hosts).toEqual([ARKOLINK]);
  expect(await stored()).toBeNull();
});

it('renews a self-hosted grant at its configured issuer', async () => {
  const calls = provider();
  await signIn();
  await expire();
  expect((await request('token', { provider: 'arkolink' })).status).toBe(200);
  expect(refreshes(calls)).toEqual([[PREVIOUS_ISSUER, PREVIOUS_ISSUER + '/open/v1']]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
});

it('does not retry a legacy grant when the current issuer did not answer', async () => {
  const calls = provider((host) => { if (host === ARKOLINK) throw new TypeError('network unavailable'); return undefined; });
  await signIn();
  cutOver();
  await expire();
  expect((await request('token', { provider: 'arkolink' })).status).toBe(503);
  // The refresh token may have been spent, so it is not replayed on the other host.
  expect(refreshes(calls)).toEqual([[ARKOLINK, ARKOLINK + '/open/v1']]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'uncertain' });
});

it('leaves a saved grant unclaimed while its previous audience is unconfigured', async () => {
  const calls = provider();
  await signIn();
  await expire();
  envOverride.ARKOLINK_API_BASE = ARKOLINK;
  envOverride.PREVIOUS_CREDENTIAL_AUDIENCE = '';
  const response = await request('token', { provider: 'arkolink' });
  expect(response.status).toBe(503);
  expect(refreshes(calls)).toEqual([]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
  expect(await env.DB.prepare("SELECT refresh_started FROM account_credentials WHERE provider='arkolink'").first('refresh_started')).toBeNull();
  envOverride.PREVIOUS_CREDENTIAL_AUDIENCE = 'harbor';
  expect((await request('token', { provider: 'arkolink' })).status).toBe(200);
  expect(refreshes(calls)).toHaveLength(1);
});

it('does not try a saved audience against a different private issuer binding', async () => {
  const calls = provider();
  await signIn();
  await expire();
  envOverride.ARKOLINK_API_BASE = ARKOLINK;
  envOverride.PREVIOUS_CREDENTIAL_AUDIENCE = 'different-audience';
  expect((await request('token', { provider: 'arkolink' })).status).toBe(503);
  expect(refreshes(calls)).toEqual([]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
});
