import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { upstream } from '../src/upstream';
import { resetDb } from './helpers';
import { openAuth, sealAuth } from '../src/account-auth';

// Stored sign-ins move from the Harbor open API audience to the Arkolink one when they
// refresh. The move must never sign anyone out: if the provider refuses the move, the
// credential refreshes once more where it was before anything is treated as invalid.
const origin = 'https://hearthroom.club';
const HARBOR = 'https://api.harperharbor.com';
const ARKOLINK = 'https://api.arkolink.com';
const FIXED = 'hearthroom-fixed-client';
let cookies: Record<string, string> = {};
let envOverride: Record<string, string> = {};
const authEnv = () => ({ ...env, AUTH_ENABLED: 'true', AUTH_SILENT_ENABLED: 'true', AUTH_ALLOWED_ORIGINS: origin,
  AUTH_KEYRING: JSON.stringify({ active: 'test', keys: { test: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } }),
  HARBOR_CLIENT_ID: FIXED, ...envOverride }) as any;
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
function provider(refuse: Refusal = () => undefined) {
  let serial = 0;
  vi.spyOn(upstream, 'fetchMe').mockResolvedValue({ accountNumId: 22, nickName: 'Test account', avatar: '' } as any);
  vi.spyOn(upstream, 'fetchMyRoles').mockResolvedValue({ items: [], hasNext: false } as any);
  const calls: Array<{ host: string; resource: string | null; grant: string | null }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/register') return Response.json({ client_id: 'registered-client' });
    if (url.pathname === '/oauth/revoke') return new Response('');
    if (url.pathname.endsWith('/open/v1/me/referral')) return Response.json({ registeredAt: new Date().toISOString() });
    if (url.pathname !== '/oauth/token') throw new Error('unexpected upstream ' + url);
    const body = new URLSearchParams(String(init?.body));
    calls.push({ host: url.origin, resource: body.get('resource'), grant: body.get('grant_type') });
    const refused = refuse(url.origin, body.get('grant_type'));
    if (refused) return refused;
    return Response.json({ access_token: `access-${++serial}`, refresh_token: `refresh-${serial}`, expires_in: 3600 });
  });
  return calls;
}
const invalidGrant = () => Response.json({ error: 'invalid_grant' }, { status: 400 });

async function signIn() {
  const start = await request('start', { provider: 'harbor', returnTo: '/me' });
  const state = new URL((await start.json() as any).url).searchParams.get('state');
  const done = await request('complete', { code: '22', state });
  expect(done.status).toBe(200);
}
async function expire() {
  const row = await env.DB.prepare("SELECT * FROM account_credentials WHERE provider='harbor'").first<any>();
  const purpose = `credential:harbor:${row.external_id}:${row.generation}`;
  const pair = await openAuth<any>(authEnv(), purpose, row.payload);
  pair.expiresAt = 0;
  await env.DB.prepare('UPDATE account_credentials SET expires_at=0,payload=? WHERE generation=?').bind(await sealAuth(authEnv(), purpose, pair), row.generation).run();
}
const stored = () => env.DB.prepare("SELECT audience, state FROM account_credentials WHERE provider='harbor'").first<{ audience: string; state: string }>();
const refreshes = (calls: ReturnType<typeof provider>) => calls.filter(c => c.grant === 'refresh_token').map(c => [c.host, c.resource]);

beforeEach(async () => { await resetDb(); cookies = {}; envOverride = {}; });
afterEach(() => vi.restoreAllMocks());

it('keeps refreshing on Harbor until the move is switched on', async () => {
  const calls = provider();
  await signIn();
  for (const value of [undefined, '', 'harbor', 'ARKOLINK', 'other']) {
    // undefined: the variable is absent, whatever wrangler.toml currently sets.
    (envOverride as Record<string, string | undefined>).CREDENTIAL_AUDIENCE_TARGET = value;
    await expire();
    expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  }
  expect(refreshes(calls)).toEqual(Array.from({ length: 5 }, () => [HARBOR, HARBOR + '/open/v1']));
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
});

it('moves a Harbor sign-in to Arkolink on refresh and back again when switched back', async () => {
  const calls = provider();
  await signIn();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  expect(await stored()).toEqual({ audience: 'arkolink', state: 'active' });
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'harbor';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
  expect(refreshes(calls)).toEqual([
    [ARKOLINK, ARKOLINK + '/open/v1'],
    [ARKOLINK, ARKOLINK + '/open/v1'],
    [HARBOR, HARBOR + '/open/v1'],
  ]);
});

it('refreshes where it was when the provider refuses the move, and keeps the sign-in', async () => {
  const calls = provider((host) => host === ARKOLINK ? invalidGrant() : undefined);
  await signIn();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
  expect(refreshes(calls)).toEqual([[ARKOLINK, ARKOLINK + '/open/v1'], [HARBOR, HARBOR + '/open/v1']]);
});

it('refreshes on Arkolink when moving back to Harbor is refused', async () => {
  const calls = provider();
  await signIn();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  vi.restoreAllMocks();
  const later = provider((host) => host === HARBOR ? invalidGrant() : undefined);
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'harbor';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  expect(await stored()).toEqual({ audience: 'arkolink', state: 'active' });
  expect(refreshes(later)).toEqual([[HARBOR, HARBOR + '/open/v1'], [ARKOLINK, ARKOLINK + '/open/v1']]);
  expect(calls.length).toBeGreaterThan(0);
});

it('asks to sign in again only when both hosts refuse the refresh', async () => {
  const calls = provider((_host, grant) => grant === 'refresh_token' ? invalidGrant() : undefined);
  await signIn();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await expire();
  const response = await request('token', { provider: 'harbor' });
  expect(response.status).toBe(401);
  expect((await response.json() as any).error).toBe('auth_reauthorization_required');
  expect(await stored()).toBeNull();
  expect(refreshes(calls)).toEqual([[ARKOLINK, ARKOLINK + '/open/v1'], [HARBOR, HARBOR + '/open/v1']]);
});

it('does not retry elsewhere when the move failed without an answer', async () => {
  const calls = provider((host) => { if (host === ARKOLINK) throw new TypeError('network unavailable'); return undefined; });
  await signIn();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(503);
  // The refresh token may have been spent, so it is not replayed on the other host.
  expect(refreshes(calls)).toEqual([[ARKOLINK, ARKOLINK + '/open/v1']]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'uncertain' });
});

it('leaves sign-ins from other clients on Harbor', async () => {
  const calls = provider();
  envOverride.HARBOR_CLIENT_ID = '';
  await signIn();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await expire();
  expect((await request('token', { provider: 'harbor' })).status).toBe(200);
  expect(refreshes(calls)).toEqual([[HARBOR, HARBOR + '/open/v1']]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
});

it('signs in new players at Harbor while the move is on', async () => {
  const calls = provider();
  envOverride.CREDENTIAL_AUDIENCE_TARGET = 'arkolink';
  await signIn();
  expect(calls.filter(c => c.grant === 'authorization_code').map(c => [c.host, c.resource])).toEqual([[HARBOR, HARBOR + '/open/v1']]);
  expect(await stored()).toEqual({ audience: 'harbor', state: 'active' });
});
