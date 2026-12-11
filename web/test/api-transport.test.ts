import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiBaseOf, oauthBaseOf } from '../src/lib/provider';
import { oauthResource, useProviderUpstream } from '../src/lib/config';

// Deployment variables select the artifact's rollout. Individual test cases set
// their own policy so both direct rollback and phase-two CI runs remain testable.
beforeEach(() => {
  vi.stubEnv('VITE_ARKOLINK_API_TRANSPORT', 'proxy');
  vi.stubEnv('VITE_ARKOLINK_PROXY_HOSTS', 'sukisuki.chat,sukisuki.pro');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); useProviderUpstream(); });

it('keeps a failed profile request on the proxy without a direct retry', async () => {
  vi.stubGlobal('location', { origin: 'https://sukisuki.chat' });
  useProviderUpstream();
  const fetcher = vi.fn().mockRejectedValue(new TypeError('synthetic network error'));
  vi.stubGlobal('fetch', fetcher);
  const { fetchMe } = await import('../src/lib/api');
  await expect(fetchMe('synthetic')).rejects.toThrow('synthetic network error');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe('https://sukisuki.chat/arkolink-api/open/v1/me');
});

it('renews and revokes current credentials at the current issuer on a proxy-enabled site', async () => {
  vi.stubGlobal('location', { origin: 'https://sukisuki.chat' });
  useProviderUpstream();
  const { resetManagedAuthForTest } = await import('../src/lib/managed-auth');
  resetManagedAuthForTest(false);
  localStorage.clear();
  localStorage.setItem('hearthroom.provider', 'arkolink');
  const { persist, refresh, revokeSession } = await import('../src/lib/oauth');
  persist({
    issuer: 'current', clientId: 'synthetic-client', accessToken: 'stale',
    refreshToken: 'synthetic-refresh', expiresAt: Date.now() - 1,
  });
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    if (String(url).endsWith('/oauth/token')) {
      expect(new URLSearchParams(String(init?.body)).get('resource')).toBe('https://api.arkolink.com/open/v1');
      return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-rotated', expires_in: 3600 });
    }
    return new Response(null, { status: 200 });
  });
  expect((await refresh('arkolink'))?.accessToken).toBe('synthetic-access');
  await revokeSession('arkolink');
  expect(calls).toEqual(['https://api.arkolink.com/oauth/token', 'https://api.arkolink.com/oauth/revoke']);
});

it.each(['sukisuki.chat', 'sukisuki.pro', 'play.sukisuki.chat', 'play.sukisuki.pro', 'www.sukisuki.chat', 'www.sukisuki.pro'])('uses absolute same-origin transport on %s while OAuth stays canonical', host => {
  vi.stubGlobal('location', { origin: `https://${host}` });
  expect(apiBaseOf()).toBe(`https://${host}/arkolink-api`);
  expect(useProviderUpstream()).toBe(`https://${host}/arkolink-api`);
  expect(oauthBaseOf()).toBe('https://api.arkolink.com');
  expect(oauthResource()).toBe('https://api.arkolink.com/open/v1');
});

it.each(['sukisuki.ai', 'hearthroom.club', 'localhost', 'evil.example', 'c123.sukisuki.chat'])('uses the current issuer and direct API transport on unselected sites: %s', host => {
  vi.stubGlobal('location', { origin: `https://${host}` });
  expect(apiBaseOf()).toBe('https://api.arkolink.com');
  expect(oauthBaseOf()).toBe('https://api.arkolink.com');
});

it.each(['qimengchat.com', 'www.qimengchat.com', 'play.qimengchat.com', 'qimengchat1.com', 'www.qimengchat1.com', 'play.qimengchat1.com'])('includes %s in the default proxy rollout', host => {
  vi.stubEnv('VITE_ARKOLINK_PROXY_HOSTS', undefined);
  vi.stubGlobal('location', { origin: `https://${host}` });
  expect(apiBaseOf()).toBe(`https://${host}/arkolink-api`);
  expect(oauthBaseOf()).toBe('https://api.arkolink.com');
});

it('supports an explicit global direct switch and a second rollout phase', () => {
  vi.stubGlobal('location', { origin: 'https://sukisuki.chat' });
  vi.stubEnv('VITE_ARKOLINK_API_TRANSPORT', 'direct');
  expect(apiBaseOf()).toBe('https://api.arkolink.com');
  vi.stubEnv('VITE_ARKOLINK_API_TRANSPORT', 'proxy');
  vi.stubEnv('VITE_ARKOLINK_PROXY_HOSTS', 'sukisuki.ai,hearthroom.club,sukisuki.chat,sukisuki.pro');
  vi.stubGlobal('location', { origin: 'https://play.hearthroom.club' });
  expect(apiBaseOf()).toBe('https://play.hearthroom.club/arkolink-api');
});

it('requires explicit proxy opt-in and lets an empty host list disable every site', () => {
  vi.stubGlobal('location', { origin: 'https://sukisuki.chat' });
  vi.stubEnv('VITE_ARKOLINK_API_TRANSPORT', '');
  expect(apiBaseOf()).toBe('https://api.arkolink.com');
  vi.stubEnv('VITE_ARKOLINK_API_TRANSPORT', 'proxy');
  vi.stubEnv('VITE_ARKOLINK_PROXY_HOSTS', '');
  expect(apiBaseOf()).toBe('https://api.arkolink.com');
});

it('retains an explicit self-hosted upstream without routing it through the official proxy', async () => {
  vi.stubGlobal('location', { origin: 'https://sukisuki.chat' });
  vi.stubEnv('VITE_ARKOLINK_API_BASE', 'http://127.0.0.1:8888');
  vi.resetModules();
  const provider = await import('../src/lib/provider');
  expect(provider.apiBaseOf()).toBe('http://127.0.0.1:8888');
});
