import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxyApi } from '../src/api-proxy';
import { credentialBaseOf, openApiBaseOf } from '../src/providers';

// Moving the community site's open API traffic to the Arkolink host must not touch
// sign-in: the token endpoint and the OAuth resource stay on the Harbor issuer, so
// stored credentials keep refreshing exactly as before.
const PREVIOUS_ISSUER = 'https://api.previous-provider.test';
const ARKOLINK = 'https://api.arkolink.com';
afterEach(() => vi.restoreAllMocks());

const proxied = async (path: string, percent: string | undefined, init?: RequestInit) => {
  const seen: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    seen.push((input as Request).url);
    return new Response('ok');
  });
  const options = { ...env, ARKOLINK_EDGE_SECRET: 'test-proxy-secret', ARKOLINK_OPEN_API_PERCENT: percent };
  await proxyApi(new Request(`https://sukisuki.ai/arkolink-api${path}`, { ...init, headers: { 'CF-Connecting-IP': '203.0.113.7' } }), options);
  vi.restoreAllMocks();
  return seen[0];
};

describe('browser proxy', () => {
  it('keeps cached OAuth requests offline when the private issuer is absent or lacks a valid origin', async () => {
    const upstream = vi.spyOn(globalThis, 'fetch');
    const req = () => new Request('https://sukisuki.ai/arkolink-api/oauth/token', {
      method: 'POST',
      body: 'grant_type=refresh_token',
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
    });
    for (const issuer of ['', 'http://previous.test', 'https://previous.test/path', 'https://user@previous.test']) {
      const response = await proxyApi(req(), {
        ...env, ARKOLINK_EDGE_SECRET: 'fixture-proxy-secret', PREVIOUS_PROVIDER_API_ORIGIN: issuer,
      });
      expect(response.status).toBe(503);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('routes OAuth and staged open API to the private runtime origin', async () => {
    const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    const options = {
      ...env, ARKOLINK_EDGE_SECRET: 'fixture-proxy-secret', ARKOLINK_OPEN_API_PERCENT: '0',
      PREVIOUS_PROVIDER_API_ORIGIN: 'https://previous.test',
    };
    for (const path of ['/oauth/token', '/open/v1/me']) {
      await proxyApi(new Request(`https://sukisuki.ai/arkolink-api${path}`, {
        method: 'POST', body: 'fixture', headers: { 'CF-Connecting-IP': '203.0.113.7' },
      }), options);
    }
    expect(upstream.mock.calls.map(([request]) => (request as Request).url)).toEqual([
      'https://previous.test/oauth/token', 'https://previous.test/open/v1/me',
    ]);
  });

  it('sends open API and review traffic to Arkolink once fully switched', async () => {
    expect(await proxied('/open/v1/me?x=1', '100')).toBe(`${ARKOLINK}/open/v1/me?x=1`);
    expect(await proxied('/reviews/0b0e9c0e-3f1a-4c55-9a43-7f3f0f7a1b2c/open/v1/role/detail', '100'))
      .toBe(`${ARKOLINK}/open/v1/role/detail`);
  });

  it('keeps the token and revoke endpoints on the Harbor issuer at any share', async () => {
    for (const path of ['/oauth/token', '/oauth/revoke']) {
      expect(await proxied(path, '100', { method: 'POST', body: 'grant_type=refresh_token' })).toBe(`${PREVIOUS_ISSUER}${path}`);
    }
  });

  it('defaults missing and invalid shares to Arkolink; keeps explicit rollback', async () => {
    for (const percent of [undefined, '', 'abc', '101', '-5', '50.5']) {
      expect(await proxied('/open/v1/me', percent)).toBe(`${ARKOLINK}/open/v1/me`);
    }
    expect(await proxied('/open/v1/me', '0')).toBe(`${PREVIOUS_ISSUER}/open/v1/me`);
  });
});

describe('server-side open API calls', () => {
  it('never sends a saved previous-audience grant to the current issuer when the private origin is absent', () => {
    expect(() => credentialBaseOf({ ARKOLINK_API_BASE: ARKOLINK }, 'arkolink', 'harbor')).toThrow();
  });

  const base = { ARKOLINK_API_BASE: PREVIOUS_ISSUER, PREVIOUS_PROVIDER_API_ORIGIN: PREVIOUS_ISSUER, PREVIOUS_CREDENTIAL_AUDIENCE: 'harbor' };

  it('follow the same share, decided per call', () => {
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '100' })).toBe(ARKOLINK);
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '0' })).toBe(PREVIOUS_ISSUER);
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '10' }, 'arkolink', 0.05)).toBe(ARKOLINK);
    expect(openApiBaseOf({ ...base, ARKOLINK_OPEN_API_PERCENT: '10' }, 'arkolink', 0.5)).toBe(PREVIOUS_ISSUER);
  });

  it('leave self-hosted and test upstreams where they are', () => {
    expect(openApiBaseOf({ ARKOLINK_API_BASE: 'http://127.0.0.1:8899', ARKOLINK_OPEN_API_PERCENT: '100' })).toBe('http://127.0.0.1:8899');
    expect(credentialBaseOf({ ARKOLINK_API_BASE: 'http://127.0.0.1:8899' }, 'arkolink', 'arkolink')).toBe('http://127.0.0.1:8899');
    expect(credentialBaseOf(base, 'arkolink', 'arkolink')).toBe(ARKOLINK);
    expect(credentialBaseOf(base, 'arkolink', 'harbor')).toBe(PREVIOUS_ISSUER);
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
      /(?<!resource:)(apiBaseOf\([^)]*\)|ARKOLINK_API_BASE\}?)\s*\}?\s*(\+\s*)?["'`]?\/open\/v1/.test(line) && !/openApiBaseOf/.test(line));
    expect(wrong.map(w => w.where)).toEqual([]);
  });
});
