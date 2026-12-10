import { env } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { accountAuthRoutes } from '../src/account-auth';

const origin = 'https://sukisuki.ai';
const issuer = 'https://previous.provider.test';
const options = {
  ...env,
  AUTH_ENABLED: 'false',
  AUTH_ALLOWED_ORIGINS: origin,
  AUTH_PREVIOUS_PROVIDER_NAMESPACE: 'previous-service',
  AUTH_BROWSER_LEGACY_ORIGIN: issuer,
  AUTH_ROUTE_LIMIT: { limit: async () => ({ success: true }) },
  AUTH_METRICS_SECRET: 'synthetic-metrics-test',
};

function grant(body: unknown, originHeader = origin) {
  return accountAuthRoutes.request(origin + '/v1/auth/browser-grant', {
    method: 'POST',
    headers: { Origin: originHeader, 'X-Hearthroom-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, options);
}

afterEach(() => vi.restoreAllMocks());

it('binds an unmanaged browser refresh to the private issuer and original OAuth client once', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600,
  }, {headers: {'Set-Cookie': 'external=ignored'}}));
  const response = await grant({
    kind: 'refresh', namespace: 'previous-service', clientId: 'original-client', refreshToken: 'valid-grant',
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600});
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.has('set-cookie')).toBe(false);
  expect(upstream).toHaveBeenCalledTimes(1);
  const [url, init] = upstream.mock.calls[0]!;
  expect(String(url)).toBe(issuer + '/oauth/token');
  expect(new URLSearchParams(init?.body?.toString()).get('resource')).toBe(issuer + '/open/v1');
  expect(new URLSearchParams(init?.body?.toString()).get('client_id')).toBe('original-client');
  const metrics=await accountAuthRoutes.request(origin+'/internal/auth/metrics',{
    headers:{Authorization:'Bearer synthetic-metrics-test'},
  },options);
  expect(await metrics.text()).toContain('hearthroom_auth_operations_total{operation="browser-grant",provider="site",outcome="ok"} 1');
});

it('rejects a foreign origin and unrelated grant namespace before making an upstream request', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch');
  const body = {kind: 'refresh', namespace: 'retired', clientId: 'other-client', refreshToken: 'token'};
  expect((await grant(body, 'https://outside.test')).status).toBe(403);
  expect((await grant(body)).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});

it('blocks an incomplete cutover configuration before the browser can change receipt namespaces', async () => {
  const cutover = { ...options, AUTH_PROVIDER_CUTOVER_REQUIRED: 'true' };
  const requestConfig = (overrides = {}) => accountAuthRoutes.request(origin + '/v1/auth/config', {}, { ...cutover, ...overrides });
  expect((await requestConfig({ AUTH_PREVIOUS_PROVIDER_NAMESPACE: '' })).status).toBe(503);
  expect((await requestConfig({ PREVIOUS_PROVIDER_API_ORIGIN: '' })).status).toBe(503);
  expect((await requestConfig({ AUTH_BROWSER_LEGACY_ORIGIN: '' })).status).toBe(503);
  expect(await (await requestConfig()).json()).toEqual({
    managed: false, previousProvider: 'previous-service', browserGrantBridge: true,
  });
});

it('requires the existing fixed OAuth client in a managed cutover without registering a replacement', async () => {
  const managed = {
    ...options, AUTH_PROVIDER_CUTOVER_REQUIRED: 'true', AUTH_ENABLED: 'true',
    AUTH_KEYRING: JSON.stringify({ active: 'fixture', keys: { fixture: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } }),
    ARKOLINK_CLIENT_ID: '',
  };
  const upstream = vi.spyOn(globalThis, 'fetch');
  expect((await accountAuthRoutes.request(origin + '/v1/auth/config', {}, managed)).status).toBe(503);
  expect((await accountAuthRoutes.request(origin + '/v1/auth/start', {
    method: 'POST',
    headers: { Origin: origin, 'X-Hearthroom-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'arkolink' }),
  }, managed)).status).toBe(503);
  expect(upstream).not.toHaveBeenCalled();
});
