import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { OPENING_PAGE_UPLOAD_MAX_BYTES, proxyApi } from '../src/api-proxy';
import { bumpApiProxy, opsMetrics } from '../src/ops-metrics';

afterEach(() => vi.restoreAllMocks());
const options = {
  ...env, PREVIOUS_PROVIDER_BINDING_PREFIX: 'ORIGINAL', ORIGINAL_HEARTHROOM_PROXY_SECRET: 'test-proxy-secret',
};
const request = (path: string, init?: RequestInit) => new Request(`https://sukisuki.chat/arkolink-api${path}`, {
  ...init, headers: { 'CF-Connecting-IP': '203.0.113.7', ...init?.headers },
});

it('exports a single continuous proxy counter when the durable metric key is privately configured', async () => {
  const db = env.DB;
  const key = 'synthetic_previous_proxy';
  await db.prepare("INSERT OR REPLACE INTO ops_metrics(metric,operation,outcome,value) VALUES (?,'profile:false','5xx',20)").bind(key).run();
  await bumpApiProxy(db, request('/open/v1/me'), 503, key);
  const lines = (await opsMetrics(db, key)).split('\n').filter(line =>
    line.startsWith('hearthroom_api_proxy_requests_total{route="profile",status_class="5xx",websocket="false"}'));
  expect(lines).toEqual(['hearthroom_api_proxy_requests_total{route="profile",status_class="5xx",websocket="false"} 21']);
});

it('forwards method, query, bearer and body to a fixed host, replacing proxy claims', async () => {
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const req = input as Request;
    expect(req.url).toBe('https://api.previous-provider.test/open/v1/me?x=a%2Fb');
    expect(req.method).toBe('PATCH');
    expect(req.headers.get('Authorization')).toBe('Bearer synthetic');
    expect(req.headers.get('Content-Type')).toBe('application/json');
    expect(req.headers.get('X-Arkolink-Client-IP')).toBe('203.0.113.7');
    expect(req.headers.get('X-Arkolink-Edge-Secret')).toBe('test-proxy-secret');
    expect(req.headers.has('Cookie')).toBe(false);
    expect(req.headers.has('X-Forwarded-For')).toBe(false);
    expect(req.headers.has('X-Hosting-Key')).toBe(false);
    expect(req.headers.has('X-Internal-Admin')).toBe(false);
    expect(req.headers.get('language')).toBe('ja');
    expect(req.headers.get('X-Device-Token')).toBe('synthetic-device');
    expect(req.redirect).toBe('manual');
    expect(await req.text()).toBe('{"synthetic":true}');
    return new Response('ok', { status: 201, headers: { 'Set-Cookie': 'foreign=value' } });
  });
  const res = await proxyApi(request('/open/v1/me?x=a%2Fb', {
    method: 'PATCH', body: '{"synthetic":true}', headers: {
      Authorization: 'Bearer synthetic', 'Content-Type': 'application/json', Cookie: 'hr_auth=private',
      'X-Harbor-Client-IP': '1.2.3.4', 'X-Harbor-Edge-Secret': 'forged', 'X-Forwarded-For': '1.2.3.4',
      'X-Hosting-Key': 'synthetic-private', 'X-Internal-Admin': 'synthetic-private', language: 'ja', 'X-Device-Token': 'synthetic-device',
    },
  }), options);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(res.status).toBe(201);
  expect(res.headers.has('Set-Cookie')).toBe(false);
});

it('serves the API proxy with verified edge provenance and the current binding', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const req = input as Request;
    expect(new URL(req.url).pathname).toBe('/open/v1/me');
    expect(req.headers.get('X-Arkolink-Client-IP')).toBe('203.0.113.7');
    expect(req.headers.get('X-Arkolink-Edge-Secret')).toBe('new-secret');
    expect(req.headers.has('X-Harbor-Client-IP')).toBe(false);
    expect(req.headers.has('X-Harbor-Edge-Secret')).toBe(false);
    return new Response('proxied');
  });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://sukisuki.chat/arkolink-api/open/v1/me`, {
    headers: {
      'CF-Connecting-IP': '203.0.113.7',
      'X-Arkolink-Client-IP': '192.0.2.8', 'X-Arkolink-Edge-Secret': 'forged',
      'X-Harbor-Client-IP': '192.0.2.9', 'X-Harbor-Edge-Secret': 'forged',
    },
  }), { ...options, ARKOLINK_EDGE_SECRET: 'new-secret' }, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('proxied');
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('returns the first SSE chunk before the upstream closes', async () => {
  let finish!: () => void;
  const stream = new ReadableStream<Uint8Array>({ start(c) {
    c.enqueue(new TextEncoder().encode('data: first\n\n'));
    finish = () => { c.enqueue(new TextEncoder().encode('data: last\n\n')); c.close(); };
  } });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
  const res = await proxyApi(request('/open/v1/conversation/stream'), options);
  const reader = res.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: first\n\n');
  finish();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: last\n\n');
  expect((await reader.read()).done).toBe(true);
});

it('starts forwarding an upload before the request body is complete', async () => {
  let finish!: () => void;
  const body = new ReadableStream<Uint8Array>({ start(c) {
    c.enqueue(new TextEncoder().encode('first'));
    finish = () => c.close();
  } });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const reader = (input as Request).body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first');
    finish();
    expect((await reader.read()).done).toBe(true);
    return new Response('stored');
  });
  const res = await proxyApi(request('/open/v1/image/upload', { method: 'POST', body }), options);
  expect(await res.text()).toBe('stored');
});

it('keeps upgrade and failure counts bounded and visible in the actual metrics endpoint', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }));
  const ctx = createExecutionContext();
  const res = await worker.fetch(request('/open/v1/conversation/ws?ticket=synthetic-private', { headers: { Upgrade: 'websocket' } }), options, ctx);
  expect(res.status).toBe(401);
  await waitOnExecutionContext(ctx);
  const metricsResponse = await worker.fetch(new Request('https://sukisuki.chat/metrics'), options, createExecutionContext());
  const text = await metricsResponse.text();
  expect(text).toContain('hearthroom_api_proxy_requests_total{route="conversation",status_class="4xx",websocket="true"}');
  expect(text).not.toContain('synthetic-private');
});

it('preserves a WebSocket upgrade and bidirectional messages', async () => {
  const pair = new WebSocketPair();
  pair[1].accept();
  pair[1].addEventListener('message', e => pair[1].send(`echo:${e.data}`));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    expect((input as Request).headers.get('Upgrade')).toBe('websocket');
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  const res = await proxyApi(request('/open/v1/conversation/ws', { headers: { Upgrade: 'websocket' } }), options);
  expect(res.status).toBe(101);
  const socket = res.webSocket!;
  socket.accept();
  const reply = new Promise(resolve => socket.addEventListener('message', e => resolve(e.data), { once: true }));
  socket.send('synthetic');
  expect(await reply).toBe('echo:synthetic');
  socket.close();
});

it('fails closed for missing trusted IP/secret, sandbox hosts and non-public API paths', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch');
  const missingPreviousSecret = { ...options, ORIGINAL_HEARTHROOM_PROXY_SECRET: '' };
  expect((await proxyApi(request('/open/v1/me'), missingPreviousSecret)).status).toBe(503);
  for (const path of ['/auth/session', '/metrics', '//evil.example/open/v1/me', '/open/v1/../admin', '/open/v1/%2f%2fevil.example']) {
    expect((await proxyApi(request(path), options)).status).toBe(404);
  }
  expect((await proxyApi(new Request('https://c123.sukisuki.ai/arkolink-api/open/v1/me'), options)).status).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not follow upstream redirects or retry transport failures', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 307, headers: { Location: 'https://assets.arkolink.com/file' } }));
  const res = await proxyApi(request('/open/v1/media/file'), options);
  expect(res.status).toBe(307);
  expect(res.headers.get('Location')).toBe('https://assets.arkolink.com/file');
  fetcher.mockRejectedValue(new Error('private upstream detail'));
  expect((await proxyApi(request('/open/v1/me'), options)).status).toBe(502);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('dispatches before D1 admission and records bounded Prometheus dimensions', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
  const ctx = createExecutionContext();
  const res = await worker.fetch(request('/open/v1/me'), options, ctx);
  expect(await res.text()).toBe('ok');
  await waitOnExecutionContext(ctx);
  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_api_proxy_requests_total{route="profile",status_class="2xx",websocket="false"}');
  expect(metrics).not.toContain('203.0.113.7');
  expect(metrics).not.toContain('synthetic');
});

it('avoids success hot rows with weighted sampling and never writes local 404 metrics', async () => {
  const run = vi.fn().mockResolvedValue({});
  const bind = vi.fn((..._values: unknown[]) => ({ run }));
  const prepare = vi.fn(() => ({ bind }));
  const db = { prepare } as unknown as D1Database;
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  await bumpApiProxy(db, request('/open/v1/me'), 200);
  expect(prepare).not.toHaveBeenCalled();
  random.mockReturnValue(0);
  await bumpApiProxy(db, request('/open/v1/me'), 200);
  expect(bind.mock.calls.at(-1)?.[3]).toBe(100);
  random.mockReturnValue(0.5);
  await bumpApiProxy(db, request('/open/v1/conversation/ws', { headers: { Upgrade: 'websocket' } }), 101);
  expect(bind.mock.calls.at(-1)?.[3]).toBe(1);
  expect(bind.mock.calls.at(-1)?.[2]).toBe('1xx');
  await bumpApiProxy(db, request('/open/v1/me'), 503);
  expect(bind.mock.calls.at(-1)?.[3]).toBe(1);
  prepare.mockClear();
  const ctx = createExecutionContext();
  const denied = await worker.fetch(request('/console/v1/me'), { ...options, DB: db }, ctx);
  expect(denied.status).toBe(404);
  await waitOnExecutionContext(ctx);
  expect(prepare).not.toHaveBeenCalled();
});

it('preserves GPC so the upstream profile omits optional analytics identity', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const gpc = (input as Request).headers.get('Sec-GPC') === '1';
    return Response.json(gpc ? { ok: true } : { ok: true, analytics: { payerType: 'none' } });
  });
  const optedOut = await proxyApi(request('/open/v1/me', { headers: { 'Sec-GPC': '1' } }), options);
  expect(await optedOut.json()).toEqual({ ok: true });
  expect((upstream.mock.calls[0]![0] as Request).headers.get('Sec-GPC')).toBe('1');
  const ordinary = await proxyApi(request('/open/v1/me'), options);
  expect(await ordinary.json()).toHaveProperty('analytics');
  expect((upstream.mock.calls[1]![0] as Request).headers.has('Sec-GPC')).toBe(false);
});

it('carries only the review selector from its scoped path for both HTTP and WebSocket',async()=>{
 const id='11111111-1111-4111-8111-111111111111';
 vi.spyOn(globalThis,'fetch').mockImplementation(async input=>{
  const req=input as Request;expect(new URL(req.url).pathname).toMatch(/^\/open\/v1\//);expect(req.headers.get('X-Hearthroom-Review')).toBe(id);return new Response(null,{status:204});
 });
 for(const path of ['/role/detail?roleId=synthetic','/conversation/ws?protocolVersion=2'])expect((await proxyApi(request(`/reviews/${id}/open/v1${path}`,{headers:{'X-Hearthroom-Review':'forged'}}),options)).status).toBe(204);
 expect((await proxyApi(request('/reviews/bad/open/v1/me'),options)).status).toBe(404);
});

// 開場網頁的原始上傳：上游要 Content-Length（沒有就 411），代理要串流轉送、不能把 100 MB 讀進 Worker。
describe('opening page raw upload', () => {
  const path = '/open/v1/role/role-1/opening-page?version=3';
  it('streams the body upstream with the exact declared Content-Length', async () => {
    const page = '<p>' + 'a'.repeat(70000) + '</p>';
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({ start(c) {
      c.enqueue(new TextEncoder().encode(page.slice(0, 10)));
      finish = () => { c.enqueue(new TextEncoder().encode(page.slice(10))); c.close(); };
    } });
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const req = input as Request;
      expect(req.url).toBe(`https://api.previous-provider.test${path}`);
      expect(req.method).toBe('PUT');
      expect(req.headers.get('Content-Length')).toBe(String(page.length));
      const reader = req.body!.getReader();
      // 第一段在客戶端送完之前就到了：串流，不是整份讀完再送
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(page.slice(0, 10));
      finish();
      let rest = '';
      for (;;) { const { done, value } = await reader.read(); if (done) break; rest += new TextDecoder().decode(value); }
      expect(page.slice(0, 10) + rest).toBe(page);
      return Response.json({ version: 4 });
    });
    const res = await proxyApi(request(path, { method: 'PUT', body, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(page.length) }, duplex: 'half' } as RequestInit), options);
    expect(res.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('answers 411 without calling upstream when the client sent no length', async () => {
    const upstream = vi.spyOn(globalThis, 'fetch');
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('<p>x</p>')); c.close(); } });
    const res = await proxyApi(request(path, { method: 'PUT', body, duplex: 'half' } as RequestInit), options);
    expect(res.status).toBe(411);
    expect(await res.json()).toEqual({ error: 'invalid_param' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('answers 413 above the contract limit without calling upstream', async () => {
    expect(OPENING_PAGE_UPLOAD_MAX_BYTES).toBe(100_000_000 + 64 * 1024);
    const upstream = vi.spyOn(globalThis, 'fetch');
    const res = await proxyApi(request(path, { method: 'PUT', body: 'x', headers: { 'Content-Length': String(OPENING_PAGE_UPLOAD_MAX_BYTES + 1) } }), options);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'file_too_large' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('forwards an empty body (clears the page) with Content-Length 0', async () => {
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const req = input as Request;
      expect(req.headers.get('Content-Length')).toBe('0');
      expect(await req.text()).toBe('');
      return Response.json({ version: 4 });
    });
    const res = await proxyApi(request(path, { method: 'PUT', body: '', headers: { 'Content-Length': '0' } }), options);
    expect(res.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

describe('author asset revalidation', () => {
  const serve = '/open/v1/role/author-asset/serve?roleId=synthetic&includeFeatures=cardContexts';
  const upstream = (status: number, cacheControl: string, etag: string | null = '"synthetic-etag"') => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(status === 304 ? null : '{"rules":[]}', {
    status, headers: { 'Cache-Control': cacheControl, Vary: 'Authorization', ...(etag ? { ETag: etag } : {}) },
  }));

  it('keeps the browser revalidation the upstream allows, so a repeat entry gets 304', async () => {
    const mock = upstream(200, 'private, no-cache');
    const res = await proxyApi(request(serve, { headers: { Authorization: 'Bearer synthetic' } }), options);
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(res.headers.get('ETag')).toBe('"synthetic-etag"');
    expect(res.headers.get('Vary')).toBe('Authorization');
    mock.mockRestore();
    const again = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      expect((input as Request).headers.get('If-None-Match')).toBe('"synthetic-etag"');
      return new Response(null, { status: 304, headers: { 'Cache-Control': 'private, no-cache', ETag: '"synthetic-etag"' } });
    });
    const revalidated = await proxyApi(request(serve, { headers: { Authorization: 'Bearer synthetic', 'If-None-Match': '"synthetic-etag"' } }), options);
    expect(again).toHaveBeenCalledTimes(1);
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get('Cache-Control')).toBe('private, no-cache');
  });

  it('stays no-store when the upstream did not ask for private revalidation', async () => {
    for (const [cc, etag] of [['public, max-age=60', '"e"'], ['private, no-store', '"e"'], ['no-cache', '"e"'], ['private, no-cache', null]] as const) {
      upstream(200, cc, etag);
      const res = await proxyApi(request(serve), options);
      expect(res.headers.get('Cache-Control'), cc).toBe('private, no-store');
      vi.restoreAllMocks();
    }
  });

  it('keeps every other route and the review path no-store', async () => {
    for (const path of ['/open/v1/me', '/open/v1/role/author-asset/opening?roleId=synthetic', '/reviews/00000000-0000-4000-8000-000000000000/open/v1/role/author-asset/serve?roleId=synthetic']) {
      upstream(200, 'private, no-cache');
      const res = await proxyApi(request(path), options);
      expect(res.headers.get('Cache-Control'), path).toBe('private, no-store');
      vi.restoreAllMocks();
    }
    upstream(200, 'private, no-cache');
    const post = await proxyApi(request('/open/v1/role/author-asset/serve?roleId=synthetic', { method: 'POST', body: '{}' }), options);
    expect(post.headers.get('Cache-Control')).toBe('private, no-store');
  });
});
