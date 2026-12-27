import { CARD_ASSET_HEADERS, cardAssetHeaders, isCardAssetRead, readerKind } from './card-asset-credential';
import { clientIp } from './client-ip';
import { API_PROXY_PREFIX } from '../shared/api-proxy';
import { servingRootOf } from '../shared/site-hosts';
import { everyoneHas, gateMode, ROOM_AI_GATE_TTL_MS } from './feature-gates';
import type { Env } from './types';
import { ARKOLINK_OPEN_API, edgeSecretOf, openApiOrigin, previousApiOrigin } from './providers';
import { roomsOf } from './room-cards';
import { handleRoomApiProxy } from './room-version';

export function apiProxyRequestPath(pathname: string): { path: string } | null {
  if (pathname === API_PROXY_PREFIX || pathname.startsWith(`${API_PROXY_PREFIX}/`)) {
    return { path: pathname.slice(API_PROXY_PREFIX.length) };
  }
  return null;
}
export const PROXY_ROUTES = ['conversation', 'media', 'profile', 'wallet', 'oauth', 'other'] as const;
export type ProxyRoute = typeof PROXY_ROUTES[number];
const FORWARDED_HEADERS = [
  'Authorization', 'Content-Type', 'Accept', 'Accept-Language', 'User-Agent', 'Origin', 'Sec-GPC', 'language',
  'X-Device-Token', 'X-Client-Platform', 'X-API-Version', 'X-From', 'Idempotency-Key', 'Last-Event-ID',
  'Range', 'If-Match', 'If-None-Match', 'If-Modified-Since', 'If-Unmodified-Since',
  'Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version', 'Sec-WebSocket-Protocol', 'Sec-WebSocket-Extensions',
] as const;

// 開場網頁的原始上傳（PUT /open/v1/role/{roleId}/opening-page）：上游要 Content-Length，沒有就回 411。
// 串流本體轉送時 Worker 不會帶長度，所以照客戶端宣告的長度用 FixedLengthStream 轉一手（仍是串流，不整份讀進來）。
// 上限照上游的開場網頁上限（100000000 位元組，十進位 100 MB）加一點餘裕，超過的在這裡就擋，不佔上游的頻寬。
const OPENING_PAGE_UPLOAD = /^\/open\/v1\/role\/[^/]+\/opening-page$/;
export const OPENING_PAGE_MAX_BYTES = 100_000_000;
export const OPENING_PAGE_UPLOAD_MAX_BYTES = OPENING_PAGE_MAX_BYTES + 64 * 1024;

/**
 * 有宣告長度的原始上傳本體；回 Response 時是本地就拒絕。
 * FixedLengthStream 讓送出去的請求在線上帶長度；Request 物件的標頭上看不到它，所以另外照實寫一份 Content-Length。
 */
function openingPageUploadBody(request: Request, path: string): { body: ReadableStream | string; length: number } | Response | null {
  if (request.method !== 'PUT' || !OPENING_PAGE_UPLOAD.test(path)) return null;
  const declared = request.headers.get('Content-Length') ?? '';
  if (!/^\d+$/.test(declared)) {
    return Response.json({ error: 'invalid_param' }, { status: 411, headers: { 'Cache-Control': 'no-store' } });
  }
  const length = Number(declared);
  if (length > OPENING_PAGE_UPLOAD_MAX_BYTES) {
    return Response.json({ error: 'file_too_large' }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
  }
  if (length === 0 || !request.body) return { body: '', length: 0 };
  return { body: request.body.pipeThrough(new FixedLengthStream(length)), length };
}

// 作者資產（顯示規則）一份可達十幾 MB。Provider 對它回 `private, no-cache`＋ETag：瀏覽器自己存、每次帶 If-None-Match
// 回來驗證，內容沒變就是 304。這裡若一律改成 no-store，瀏覽器不存，第二次進對話照樣整份重下（2026-12-02 正式站
// 4 小時約 5,000 次 serve、0 次 304）。只放行這一支 GET，且上游必須同時宣告 private、no-cache 並帶 ETag；
// 其餘回應照舊 `private, no-store`，任何情況都不讓共享快取存（不會出現 public）。
const REVALIDATED_GET = /^\/open\/v1\/role\/author-asset\/serve$/;
export function proxyCacheControl(method: string, path: string, upstream: Response): string {
  const cc = (upstream.headers.get('Cache-Control') || '').toLowerCase();
  const directives = new Set(cc.split(',').map(d => d.trim().split('=')[0]));
  const revalidate = method === 'GET' && REVALIDATED_GET.test(path) && (upstream.status === 200 || upstream.status === 304)
    && directives.has('private') && directives.has('no-cache') && !directives.has('public') && !directives.has('no-store')
    && upstream.headers.has('ETag');
  return revalidate ? 'private, no-cache' : 'private, no-store';
}

export function proxyRoute(path: string): ProxyRoute {
  path=reviewTarget(path)?.path??roomProxyTarget(path)?.path??path;
  if (path === '/oauth/token' || path === '/oauth/revoke') return 'oauth';
  if (path.startsWith('/open/v1/conversation/')) return 'conversation';
  if (/^\/open\/v1\/(media|image|uploads?)(\/|$)/.test(path)) return 'media';
  if (/^\/open\/v1\/(?:me\/)?(wallet|credits)(\/|$)/.test(path)) return 'wallet';
  if (/^\/open\/v1\/me(\/|$)/.test(path)) return 'profile';
  return 'other';
}

function reviewTarget(path:string):{path:string;reviewId:string}|null {
 const match=path.match(/^\/reviews\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/open\/v1\/.*)$/i);
 return match?{reviewId:match[1],path:match[2]}:null;
}

export function roomProxyTarget(path: string): { path: string; roomCode: string } | null {
  const match = path.match(/^\/rooms\/([A-HJ-NP-Z2-9]{10})(\/open\/v1\/.*)$/);
  return match ? { roomCode: match[1], path: match[2] } : null;
}

export function allowedApiProxyRequest(request: Request): ReturnType<typeof apiProxyRequestPath> {
  const incoming = new URL(request.url);
  const proxy = apiProxyRequestPath(incoming.pathname);
  if (!proxy || !servingRootOf(incoming.hostname) || /%2f|%5c|\\/i.test(proxy.path)) return null;
  const { path } = proxy;
  return path.startsWith('/open/v1/') || reviewTarget(path) || roomProxyTarget(path) || path === '/oauth/token' || path === '/oauth/revoke'
    ? proxy : null;
}

const ROOM_AI_PROXY_MAX_BODY_BYTES = 2 * 1024 * 1024;
const roomFundingUnavailable = () => Response.json(
  { error: 'room_funding_unavailable' },
  { status: 403, headers: { 'Cache-Control': 'no-store' } },
);

function isGatedRoomAiProxyPath(path: string): boolean {
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { return true; }
  const norm = decoded.replace(/\/+/g, '/').replace(/\/$/, '');
  return norm === '/open/v1/room-funding/start'
    || norm === '/open/v1/room-ai/ask';
}

/**
 * 嚴格從原始 JSON 頂層物件取出唯一且精確拼寫的 `roomId`。
 * 計費伺服器（Go encoding/json）比對欄位不分大小寫，若頂層出現重複鍵或大小寫變體（含 \u 跳脫）
 * 如 `{"roomId":"a","roomID":"b"}`，必須一律拒絕，避免主站與計費端讀到不同房號。
 */
function extractUniqueRoomId(rawBody: string): string | null {
  let parsed: unknown;
  try { parsed = JSON.parse(rawBody); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const val = (parsed as Record<string, unknown>).roomId;
  if (typeof val !== 'string' || !val || val.length > 128) return null;

  let i = 0;
  const n = rawBody.length;
  const skipWs = () => { while (i < n && (rawBody[i] === ' ' || rawBody[i] === '\t' || rawBody[i] === '\r' || rawBody[i] === '\n')) i += 1; };
  const readString = (): string | null => {
    if (rawBody[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < n) {
      const ch = rawBody[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') {
        i += 1;
        try { return JSON.parse(rawBody.slice(start, i)) as string; } catch { return null; }
      }
      i += 1;
    }
    return null;
  };
  const skipValue = (): boolean => {
    skipWs();
    if (i >= n) return false;
    const ch = rawBody[i];
    if (ch === '"') return readString() !== null;
    if (ch === '{' || ch === '[') {
      let depth = 0;
      while (i < n) {
        const c = rawBody[i];
        if (c === '"') { if (readString() === null) return false; continue; }
        if (c === '{' || c === '[') depth += 1;
        else if (c === '}' || c === ']') { depth -= 1; if (depth === 0) { i += 1; return true; } }
        i += 1;
      }
      return false;
    }
    while (i < n && rawBody[i] !== ',' && rawBody[i] !== '}' && rawBody[i] !== ']') i += 1;
    return true;
  };

  skipWs();
  if (rawBody[i] !== '{') return null;
  i += 1;
  skipWs();
  if (rawBody[i] === '}') return null;

  let roomIdKeys = 0;
  while (i < n) {
    skipWs();
    const key = readString();
    if (key === null) return null;
    if (key.toLowerCase() === 'roomid') {
      if (key !== 'roomId') return null;
      roomIdKeys += 1;
      if (roomIdKeys > 1) return null;
    }
    skipWs();
    if (rawBody[i] !== ':') return null;
    i += 1;
    if (!skipValue()) return null;
    skipWs();
    if (rawBody[i] === ',') { i += 1; continue; }
    if (rawBody[i] === '}') { i += 1; break; }
    return null;
  }
  return roomIdKeys === 1 ? val : null;
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = request.headers.get('Content-Length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    await request.body?.cancel();
    return null;
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(merged);
}

/**
 * 站方關掉 room_ai，或分組測試時該房原開房者不在名單內：擋下開始支付／個人提問（403 room_funding_unavailable）。
 * state／stop／spending／ask/stop 一律放行，讓已付款人可查詢或停止支付。
 */
async function enforceRoomAiProxyGate(request: Request, env: Env, effectivePath: string): Promise<{ body?: string } | Response> {
  if (request.method !== 'POST' || !isGatedRoomAiProxyPath(effectivePath)) return {};
  let gate: Awaited<ReturnType<typeof gateMode>>;
  try {
    gate = await gateMode(env.DB, 'room_ai', Date.now(), ROOM_AI_GATE_TTL_MS);
  } catch {
    return roomFundingUnavailable();
  }
  if (gate.mode === 'on') return {};
  if (gate.mode === 'off') return roomFundingUnavailable();
  const rawBody = await readBoundedText(request, ROOM_AI_PROXY_MAX_BODY_BYTES);
  if (rawBody === null) return roomFundingUnavailable();
  const roomId = extractUniqueRoomId(rawBody);
  if (!roomId) return roomFundingUnavailable();
  const at = roomsOf(env);
  if (!at) return roomFundingUnavailable();
  try {
    const hostKey = await at.get(at.idFromString(roomId)).aiHostKey?.();
    if (typeof hostKey !== 'string' || !hostKey) return roomFundingUnavailable();
    const ok = await everyoneHas(env.DB, 'room_ai', [hostKey], ROOM_AI_GATE_TTL_MS);
    return ok ? { body: rawBody } : roomFundingUnavailable();
  } catch {
    return roomFundingUnavailable();
  }
}

/** Bearer-only public transport. Console routes stay outside the proxy. */
export async function proxyApi(request: Request, env: Env): Promise<Response> {
  const proxy = allowedApiProxyRequest(request);
  if (!proxy) return Response.json({ error: 'not_found' }, { status: 404 });
  const { path } = proxy;
  const room = roomProxyTarget(path);
  if (room) return handleRoomApiProxy(request, env, room.roomCode, room.path, (inner) => proxyApi(inner, env));
  const client = clientIp(request);
  const edgeSecret = edgeSecretOf(env);
  const previousOrigin = previousApiOrigin(env);
  const targetOrigin = proxyRoute(path) === 'oauth'
    ? previousOrigin : openApiOrigin(env, previousOrigin ?? ARKOLINK_OPEN_API);
  if (!edgeSecret || !client || !targetOrigin) {
    return Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const upload = openingPageUploadBody(request, path);
  if (upload instanceof Response) return upload;
  const review=reviewTarget(path);
  const gateCheck = await enforceRoomAiProxyGate(request, env, review?.path ?? path);
  if (gateCheck instanceof Response) return gateCheck;
  // Existing browser grants still use their original issuer for refresh and revocation.
  const target = new URL(targetOrigin);
  target.pathname = review?.path??path;
  target.search = new URL(request.url).search;
  // Only documented browser/public-API headers cross this boundary. Site cookies,
  // internal service keys and caller-supplied provenance are never copied.
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // The selector is untrusted: Provider checks the actual OAuth viewer with the issuer.
  if(review)headers.set('X-Hearthroom-Review',review.reviewId);
  if (upload) headers.set('Content-Length', String(upload.length));
  const country = request.cf?.country;
  if (typeof country === 'string' && /^[A-Z]{2}$/.test(country)) headers.set('CF-IPCountry', country);
  headers.set('X-Arkolink-Client-IP', client);
  headers.set('X-Arkolink-Edge-Secret', edgeSecret);
  if (isCardAssetRead(target.pathname)) {
    for (const [name, value] of Object.entries(cardAssetHeaders(env, readerKind(request), target.origin, servingRootOf(new URL(request.url).hostname)))) headers.set(name, value);
  }
  try {
    const upstream = await fetch(new Request(target, {
      method: request.method, headers, redirect: 'manual', signal: request.signal,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : upload ? upload.body : gateCheck.body !== undefined ? gateCheck.body : request.body,
    }));
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('Set-Cookie');
    for (const name of CARD_ASSET_HEADERS) responseHeaders.delete(name);
    responseHeaders.set('Cache-Control', review ? 'private, no-store' : proxyCacheControl(request.method, path, upstream));
    // Keep the stream and upgrade object intact; neither direction is buffered.
    return new Response(upstream.body, {
      status: upstream.status, statusText: upstream.statusText, headers: responseHeaders,
      ...(upstream.status === 101 ? { webSocket: upstream.webSocket } : {}),
    });
  } catch {
    return Response.json({ error: 'temporarily_unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
