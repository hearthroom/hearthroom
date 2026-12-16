import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import worker from '../src/index';

import { bindings, secret, source, visitor, origin, signed } from './edge-fixture';

afterEach(() => vi.restoreAllMocks());
const config = { ...env, ...bindings, ARKOLINK_EDGE_SECRET: 'synthetic' };

it.each([
  [source, secret, visitor, visitor],
  [source, secret, '2001:db8::1', '2001:db8::1'],
  [visitor, secret, '192.0.2.8', visitor],
  [source, 'b'.repeat(64), visitor, source],
  [source, '', visitor, source],
  [source, secret, visitor + ', ' + source, source],
  [source, secret, '999.1.2.3', source],
  [source, secret, ':::', source],
])('uses the verified client only, case %#', async (peer, key, address, expected) => {
  const forward = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const req = input as Request;
    expect(req.headers.get('X-Arkolink-Client-IP')).toBe(expected);
    for (const name of ['X-Edge-Key','X-Edge-Signature','X-Edge-Country','X-Edge-Time','X-Edge-Client-IP','X-Forwarded-For']) expect(req.headers.has(name)).toBe(false);
    expect(await req.text()).toBe('body');
    return new Response('ok');
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(origin + '/arkolink-api/open/v1/me', {
    method: 'PATCH', body: 'body', headers: await signed(peer, key, address),
  }), config, ctx);
  expect(res.status).toBe(200);
  expect(forward).toHaveBeenCalledOnce();
  await waitOnExecutionContext(ctx);
});

it('uses the same client for share limits and falls back without the binding', async () => {
  const limit = vi.fn(async () => ({ success: false }));
  for (const binding of [secret, undefined]) {
    const ctx = createExecutionContext();
    await worker.fetch(new Request(origin + '/v1/share/open', {
      method: 'POST', headers: await signed(source, secret, visitor),
    }), { ...config, CN_EDGE_SECRET: binding, VISIT_LIMIT: { limit } }, ctx);
    await waitOnExecutionContext(ctx);
  }
  expect(limit.mock.calls).toEqual([[{ key: visitor }], [{ key: source }]]);
});

it('exports only bounded trust decisions for proxy calls from the configured peer', async () => {
  const { opsMetrics } = await import('../src/ops-metrics');
  const before = await opsMetrics(env.DB);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response());
  for (const key of [secret, 'wrong']) {
    const ctx = createExecutionContext();
    await worker.fetch(new Request(origin + '/arkolink-api/open/v1/me', {
      headers: await signed(source, key, visitor),
    }), config, ctx);
    await waitOnExecutionContext(ctx);
  }
  const output = await opsMetrics(env.DB);
  for (const outcome of ['verified','fallback']) {
    const prefix = 'hearthroom_edge_identity_total{route="proxy",outcome="' + outcome + '"} ';
    const count = (text: string) => Number(text.split('\n').find(line => line.startsWith(prefix))?.slice(prefix.length) ?? 0);
    expect(count(output) - count(before)).toBe(1);
  }
});

it('strips the credentials even when the host is not served through this edge', async () => {
  const { edgeRequest, clientIp } = await import('../src/client-ip');
  const { request, verified } = await edgeRequest(new Request('https://sukisuki.ai/', {
    headers: await signed(source, secret, visitor),
  }), config);
  expect(verified).toBe(false);
  expect(clientIp(request)).toBe(source);
  expect(request.headers.has('X-Edge-Signature')).toBe(false);
  expect(request.headers.has('X-Edge-Client-IP')).toBe(false);
});

it('uses only fresh peer-signed country claims on the matching host', async () => {
  const valid = await signed();
  const stale = await signed(source, secret, visitor, 'JP', 'qimengchat1.com', 1000000000);
  for (const [headers, expected] of [
    [{}, 'US'], [valid, 'JP'], [stale, 'US'],
    [{ ...valid, 'X-Edge-Country': 'KR' }, 'US'], [{ ...valid, 'CF-Connecting-IP': visitor }, 'US'],
    [await signed(source, secret, visitor, 'XX'), 'XX'],
    [await signed(source, secret, visitor, 'KR', 'www.qimengchat1.com'), 'US'],
  ] as const) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(origin + '/v1/region', { cf: { country: 'US' }, headers }), config, ctx);
    expect(await res.json()).toMatchObject({ country: expected });
    await waitOnExecutionContext(ctx);
  }
});
