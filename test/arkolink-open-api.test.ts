import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxyHarborApi } from '../src/harbor-api-proxy';
import { credentialBaseOf, openApiBaseOf } from '../src/providers';

// Moving the community site's open API traffic to the Arkolink host must not touch
// sign-in: the token endpoint and the OAuth resource stay on the Harbor issuer, so
// stored credentials keep refreshing exactly as before.
const HARBOR = 'https://api.harperharbor.com';
const ARKOLINK = 'https://api.arkolink.com';
afterEach(() => vi.restoreAllMocks());

const proxied = async (path: string, percent: string | undefined, init?: RequestInit) => {
  const seen: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    seen.push((input as Request).url);
    return new Response('ok');
  });
  const options = { ...env, HARBOR_HEARTHROOM_PROXY_SECRET: 'test-proxy-secret', ARKOLINK_OPEN_API_PERCENT: percent };
  await proxyHarborApi(new Request(`https://sukisuki.ai/hh-api${path}`, { ...init, headers: { 'CF-Connecting-IP': '203.0.113.7' } }), options);
  vi.restoreAllMocks();
  return seen[0];
};

describe('browser proxy', () => {
  it('sends open API and review traffic to Arkolink once fully switched', async () => {
    expect(await proxied('/open/v1/me?x=1', '100')).toBe(`${ARKOLINK}/open/v1/me?x=1`);
    expect(await proxied('/reviews/0b0e9c0e-3f1a-4c55-9a43-7f3f0f7a1b2c/open/v1/role/detail', '100'))
      .toBe(`${ARKOLINK}/open/v1/role/detail`);
  });

  it('keeps the token and revoke endpoints on the Harbor issuer at any share', async () => {
    for (const path of ['/oauth/token', '/oauth/revoke']) {
      expect(await proxied(path, '100', { method: 'POST', body: 'grant_type=refresh_token' })).toBe(`${HARBOR}${path}`);
    }
  });

  it('stays on Harbor when the share is unset, zero or not a whole percentage', async () => {
    for (const percent of [undefined, '0', '', 'abc', '101', '-5', '50.5']) {
      expect(await proxied('/open/v1/me', percent)).toBe(`${HARBOR}/open/v1/me`);
    }
  });
});

describe('server-side open API calls', () => {
  const base = { PROVIDER_API_BASE_HARBOR: HARBOR };

  it('follow the same share, decided per call', () => {
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '100' })).toBe(ARKOLINK);
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '0' })).toBe(HARBOR);
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '10' }, 'harbor', 0.05)).toBe(ARKOLINK);
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '10' }, 'harbor', 0.5)).toBe(HARBOR);
  });

  it('leave self-hosted and test upstreams where they are', () => {
    expect(openApiBaseOf({ PROVIDER_API_BASE_HARBOR: 'http://127.0.0.1:8899', ARKOLINK_OPEN_API_PERCENT: '100' })).toBe('http://127.0.0.1:8899');
    expect(credentialBaseOf({ PROVIDER_API_BASE_HARBOR: 'http://127.0.0.1:8899' }, 'harbor', 'arkolink')).toBe('http://127.0.0.1:8899');
    expect(credentialBaseOf(base, 'harbor', 'arkolink')).toBe(ARKOLINK);
    expect(credentialBaseOf(base, 'harbor', 'harbor')).toBe(HARBOR);
  });
});

// Every OAuth call must keep using the Harbor issuer, and every open API call must go
// through the share. A new call site that skips either rule fails here.
describe('call sites', () => {
  const sources = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  const lines = Object.entries(sources).flatMap(([file, text]) =>
    text.split('\n').map((line, i) => ({ where: `${file.replace('../', '')}:${i + 1}`, line })));

  it('never send OAuth requests or the OAuth resource to the open API host', () => {
    const wrong = lines.filter(({ line }) => /(openApiBaseOf|openApiOrigin|apiUrl)\(/.test(line) && /\/oauth\/|resource\s*:/.test(line));
    expect(wrong.map(w => w.where)).toEqual([]);
  });

  it('never import the issuer helper under another name, which would hide it from these checks', () => {
    const aliased = lines.filter(({ line }) => /\b(open)?[aA]piBaseOf\s+as\s+\w+/.test(line));
    expect(aliased.map(w => w.where)).toEqual([]);
  });

  it('never build an open API URL from the issuer', () => {
    const wrong = lines.filter(({ line }) =>
      /(?<!resource:)(apiBaseOf\([^)]*\)|PROVIDER_API_BASE_HARBOR\}?)\s*\}?\s*(\+\s*)?["'`]?\/open\/v1/.test(line) && !/openApiBaseOf/.test(line));
    expect(wrong.map(w => w.where)).toEqual([]);
  });
});
