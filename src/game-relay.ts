import { engineTypes, inspectEngine, type Engine } from "./engine-asset";
import { checkAssetStream, Directory, unityResponse, verifiedReplay } from "./unity-data";
import { PRIMARY_HOST } from "../shared/site-hosts";
import { discardBody, encodeGitPath, githubBlockQuery, githubCommit, githubRepository, GITHUB_RAW, SHA256 } from "./game-github";
import { SANDBOX_CSP } from "./sandbox";
import type { Env } from "./types";

const MIB = 1024 * 1024;
const BUFFER_LIMIT = 8 * MIB;
const MAX_BYTES = 100 * MIB;
const ONE_YEAR = 31_536_000;
const CACHE_NAME = "hr-game-relay-v1";
const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", woff: "font/woff", woff2: "font/woff2",
  mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
  js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", json: "application/json",
  pck: "application/octet-stream",
};

const codeStatus = {
  bad_request: 400, not_registered: 403, blocked: 451, type_not_allowed: 415, hash_mismatch: 409,
  source_missing: 404, source_rate_limited: 503, too_large: 413, source_unavailable: 502,
} as const;
type ErrorCode = keyof typeof codeStatus;
type NegativeCode = "hash_mismatch" | "source_missing" | "source_rate_limited";
type Result = "redirect" | "hit" | "miss_ok" | "hash_mismatch" | "source_missing" | "rate_limited" |
  "blocked" | "denied" | "too_large" | "error";

type RelayFormat = Engine | "data";

interface Asset {
  owner: string;
  repo: string;
  commit: string;
  file: string;
  hash: string;
  bytes: number;
  signature: string;
  format?: RelayFormat;
  retry: boolean;
  mime: string | undefined;
}

function parseAsset(url: URL): Asset | null {
  if (url.pathname.length > 4096 || [...url.searchParams.keys()].some(key => !["h", "n", "s", "relay"].includes(key))) return null;
  const [, , owner, repo, rawCommit, ...parts] = url.pathname.split("/");
  if (!owner || !repo || !rawCommit || parts.length === 0) return null;
  const repository = githubRepository(owner, repo);
  const commit = githubCommit(rawCommit);
  let decoded: string[];
  try { decoded = parts.map(decodeURIComponent); } catch { return null; }
  const file = encodeGitPath(decoded);
  const [hash] = url.searchParams.getAll("h");
  const [size] = url.searchParams.getAll("n");
  const [signature] = url.searchParams.getAll("s");
  const retry = url.searchParams.get("relay");
  if (!repository || !commit || !file || !hash || !SHA256.test(hash) || !size || !/^(0|[1-9]\d*)$/.test(size) ||
      !signature || url.searchParams.getAll("h").length !== 1 || url.searchParams.getAll("n").length !== 1 ||
      url.searchParams.getAll("s").length !== 1 || url.searchParams.getAll("relay").length > 1 || (retry !== null && retry !== "1")) {
    return null;
  }
  const bytes = Number(size);
  if (!Number.isSafeInteger(bytes)) return null;
  const extension = /\.([^.]+)$/.exec(decoded.at(-1)!)?.[1]?.toLowerCase() ?? "";
  const format: RelayFormat | undefined = extension === "data"
    ? "data"
    : Object.hasOwn(engineTypes, extension) ? extension as Engine : undefined;
  return { ...repository, commit, file, hash: hash.toLowerCase(), bytes, signature, format, retry: retry === "1",
    mime: format ? "application/octet-stream" : Object.hasOwn(MIME, extension) ? MIME[extension] : undefined };
}

const assetPath = ({ owner, repo, commit, file }: Asset) => `${owner}/${repo}/${commit}/${file}`;
const hex = (digest: ArrayBuffer) => [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
const encoder = new TextEncoder();

async function hasSignature(asset: Asset, secret: string | undefined): Promise<boolean> {
  if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(asset.signature)) return false;
  const signature = Uint8Array.from(atob(asset.signature.replaceAll("-", "+").replaceAll("_", "/") + "="), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(`${assetPath(asset)}?h=${asset.hash}&n=${asset.bytes}`));
}

function commonHeaders(): Headers {
  return new Headers({ "Access-Control-Allow-Origin": "*", "Vary": "Sec-Fetch-Dest", "X-Content-Type-Options": "nosniff" });
}

function failure(code: ErrorCode, retryAfter?: number): Response {
  const headers = commonHeaders();
  headers.set("Cache-Control", "no-store");
  headers.set("X-HR-Relay-Error", code);
  if (retryAfter !== undefined) headers.set("Retry-After", String(retryAfter));
  return Response.json({ error: { code, ...(retryAfter === undefined ? {} : { retryAfter }) } }, { status: codeStatus[code], headers });
}

function assetHeaders(asset: Asset, streaming = false): Headers {
  const headers = commonHeaders();
  headers.set("Content-Type", asset.mime!);
  headers.set("ETag", `"${asset.hash}"`);
  headers.set("Cache-Control", streaming ? "public, max-age=3600, no-transform" : "public, max-age=3600");
  if (asset.mime === "image/svg+xml") headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  // A URL-backed Web Worker has its own policy. Use the same sandbox rules on its script response.
  if (asset.mime === "text/javascript") headers.set("Content-Security-Policy", SANDBOX_CSP);
  return headers;
}

function localKey(scope: string, path: string): Request {
  return new Request(`https://${PRIMARY_HOST}/.game-relay-cache/${scope}/${path}`);
}

function cacheResponse(body: BodyInit | null, ttl: number, headers: HeadersInit = {}): Response {
  const stored = new Headers(headers);
  stored.set("Cache-Control", `public, max-age=${ttl}`);
  stored.delete("Vary");
  return new Response(body, { headers: stored });
}

async function cachePut(cache: Cache, key: Request, response: Response): Promise<void> {
  await cache.put(key, response).catch(async () => discardBody(response));
}

async function blocked(db: D1Database, cache: Cache, asset: Asset): Promise<boolean> {
  const key = localKey("blocked", `${asset.owner}/${asset.repo}/${asset.commit}`);
  const entry = await cache.match(key);
  if (entry) return (await entry.text()) === "1";
  const result = !!await githubBlockQuery(db, asset.owner, asset.repo, asset.commit).first();
  await cachePut(cache, key, cacheResponse(result ? "1" : "0", 60));
  return result;
}

function retrySeconds(headers: Headers): number {
  const date = Date.now();
  const retry = headers.get("Retry-After") ?? "";
  if (/^\d+$/.test(retry)) return Math.max(1, Math.min(Number(retry), 86_400));
  const retryAt = Date.parse(retry);
  const reset = Number(headers.get("X-RateLimit-Reset")) * 1000;
  const seconds = Math.ceil(((Number.isFinite(retryAt) ? retryAt : reset) - date) / 1000);
  return seconds > 0 ? Math.min(seconds, 86_400) : 60;
}

const errorResult = (code: ErrorCode): Result =>
  code === "source_rate_limited" ? "rate_limited"
    : code === "source_missing" || code === "hash_mismatch" || code === "too_large" || code === "blocked" ? code
      : code === "source_unavailable" ? "error" : "denied";

function negative(cache: Cache, key: Request, code: NegativeCode, retry?: number) {
  const until = Date.now() + (retry === undefined ? 60 : retry) * 1000;
  return cachePut(cache, key, cacheResponse(JSON.stringify({ code, until }), Math.min(retry ?? 60, 60)));
}

async function buffered(reader: ReadableStreamDefaultReader<Uint8Array>, expected: number) {
  const bytes = new Uint8Array(expected);
  let offset = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) return offset === expected ? bytes : null;
    if (offset + item.value.byteLength > expected) {
      await reader.cancel().catch(() => {});
      return null;
    }
    bytes.set(item.value, offset);
    offset += item.value.byteLength;
  }
}

class RelayMismatch extends Error {}

function streamVerified(
  asset: Asset, body: ReadableStream<Uint8Array>, cache: Cache, key: Request, negativeKey: Request,
  ctx: Pick<ExecutionContext, "waitUntil">, report: (result: Result, bytes?: number) => void,
): Response {
  const stream = new FixedLengthStream(asset.bytes);
  const candidate = new TransformStream<Uint8Array>();
  const hash = new crypto.DigestStream("SHA-256");
  const digest = hash.digest.catch(() => null);
  const reader = body.getReader();
  const client = stream.writable.getWriter();
  const edge = candidate.writable.getWriter();
  const hashing = hash.getWriter();
  // Cache API commits only complete responses. Both outputs wait for the final verified chunk.
  const storing = cache.put(key, cacheResponse(candidate.readable, ONE_YEAR, { "X-HR-Relay-Size": String(asset.bytes) }))
    .catch(() => candidate.readable.cancel().catch(() => {}));
  ctx.waitUntil((async () => {
    let last: Uint8Array | undefined;
    let consumed = 0;
    let sent = 0;
    let edgeWritable = true;
    const copy = async (chunk: Uint8Array) => {
      await Promise.all([client.write(chunk), edgeWritable ? edge.write(chunk).catch(() => { edgeWritable = false; }) : undefined]);
      sent += chunk.byteLength;
    };
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        consumed += item.value.byteLength;
        if (consumed > asset.bytes) throw new RelayMismatch();
        await hashing.write(item.value);
        if (last) await copy(last);
        last = item.value;
      }
      await hashing.close();
      const actual = await digest;
      if (!last || consumed !== asset.bytes || !actual || hex(actual) !== asset.hash) throw new RelayMismatch();
      await copy(last);
      await Promise.all([client.close(), edgeWritable ? edge.close().catch(() => {}) : undefined]);
      report("miss_ok", sent);
    } catch (error) {
      const mismatch = error instanceof RelayMismatch;
      const reason = new Error(mismatch ? "Relay asset verification failed" : "Relay source interrupted");
      // Release the failed streaming Cache API write before attempting the negative
      // entry. Some runtime implementations serialize writes in the same cache.
      await Promise.allSettled([edge.abort(reason), hashing.abort(reason), reader.cancel(reason)]);
      if (mismatch) {
        await storing;
        await negative(cache, negativeKey, "hash_mismatch");
      }
      await client.abort(reason).catch(() => {});
      report(mismatch ? "hash_mismatch" : "error", sent);
    } finally {
      await storing;
    }
  })());
  const headers = assetHeaders(asset, true);
  headers.set("Content-Length", String(asset.bytes));
  return new Response(stream.readable, { headers, encodeBody: "manual" });
}

function validator(format: RelayFormat, size: number) {
  if (format === "data") {
    const directory = new Directory(size);
    return { consume: (bytes: Uint8Array) => directory.consume(bytes), get complete() { return directory.complete; } };
  }
  const scan = inspectEngine(format, size);
  return { consume: scan.consume, get complete() { return !scan.finish().issue; } };
}

// Cache API publishes only on successful close. Withhold the final block until
// both checks pass. A refused/evicted write falls back to digest-checked replay.
// Only completion and hashes are shared, never a request-bound I/O object.
async function stageVerified(asset: Asset, body: ReadableStream<Uint8Array>, cache: Cache, key: Request) {
  const candidate = new FixedLengthStream(asset.bytes);
  const writer = candidate.writable.getWriter();
  void writer.closed.catch(() => {});
  const storing = cache.put(key, cacheResponse(candidate.readable, ONE_YEAR, { "X-HR-Relay-Size": String(asset.bytes) }))
    .catch(() => candidate.readable.cancel().catch(() => {}));
  let last: Uint8Array | undefined;
  let committed = false;
  try {
    const hashes = await checkAssetStream(body, asset.bytes, asset.hash, validator(asset.format!, asset.bytes), async block => {
      if (last) await writer.write(last).catch(() => {});
      last = block;
    });
    if (typeof hashes !== "string" && last) {
      await writer.write(last).catch(() => {});
      await writer.close().catch(() => {});
      committed = true;
    }
    return hashes;
  } finally {
    if (!committed) await writer.abort(new Error("Asset staging failed")).catch(() => {});
    await storing;
    if (!committed) await cache.delete(key).catch(() => {});
  }
}
type SourceFailure = { code: ErrorCode; retry?: number };
async function upstreamFailure(response: Response, cache: Cache, negativeKey: Request): Promise<SourceFailure | undefined> {
  if (response.status === 200 && !(Number(response.headers.get("Content-Length")) > MAX_BYTES)) return;
  await discardBody(response);
  if (response.status === 404) {
    await negative(cache, negativeKey, "source_missing");
    return { code: "source_missing" };
  }
  if (response.status === 429 || (response.status === 403 &&
      (response.headers.has("Retry-After") || response.headers.get("X-RateLimit-Remaining") === "0"))) {
    const retry = retrySeconds(response.headers);
    await negative(cache, negativeKey, "source_rate_limited", retry);
    return { code: "source_rate_limited", retry };
  }
  return response.status === 200
    ? { code: "too_large" }
    : { code: "source_unavailable", retry: 2 };
}
const filling = new Map<string, Promise<ArrayBuffer[] | SourceFailure>>();

export async function serveGameRelay(request: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const started = performance.now();
  const url = new URL(request.url);
  const asset = request.method === "GET" ? parseAsset(url) : null;
  const rawCountry = request.cf?.country;
  const country = typeof rawCountry === "string" && /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== "XX" ? rawCountry : "";
  const report = (result: Result, bytes = 0) => {
    if (env.ANALYTICS_ENABLED === "false") return;
    const cls = asset?.mime?.split("/")[0] ?? "";
    try {
      env.EVENTS?.writeDataPoint({
        indexes: ["game_relay"], blobs: ["game_relay", result, asset?.retry ? "1" : "0", country, cls],
        doubles: [Math.max(0, performance.now() - started), bytes],
      });
    } catch { /* Analytics must never make a relay request fail. */ }
  };
  const fail = (code: ErrorCode, retry?: number) => {
    report(errorResult(code));
    return failure(code, retry);
  };
  if (!asset) return fail("bad_request");
  if (!await hasSignature(asset, env.GAME_RELAY_SECRET)) return fail("not_registered");
  try {
    const cache = await caches.open(CACHE_NAME);
    if (await blocked(env.DB, cache, asset)) return fail("blocked");
    if (!asset.mime) return fail("type_not_allowed");
    if (asset.bytes > MAX_BYTES) return fail("too_large");

    const source = `${GITHUB_RAW}/${assetPath(asset)}`;
    const dest = request.headers.get("Sec-Fetch-Dest");
    const relayCountries = (env.GAME_RELAY_COUNTRIES ?? "CN").split(",").map(item => item.trim().toUpperCase());
    if (!asset.format && !asset.retry && country && !relayCountries.includes(country) && (dest === "image" || dest === "audio")) {
      const headers = commonHeaders();
      headers.set("Location", source);
      headers.set("Cache-Control", "no-store");
      report("redirect");
      return new Response(null, { status: 302, headers });
    }

    const path = `${assetPath(asset)}?h=${asset.hash}`;
    const key = localKey(asset.format === "data" ? "unity-v1" : asset.format ? "verified-v2" : "asset", path);
    const negativeKey = localKey("negative", `${path}&n=${asset.bytes}`);
    const prior = await cache.match(negativeKey);
    if (prior) {
      const result = await prior.json<{ code: NegativeCode; until: number }>();
      if (result.until > Date.now()) return fail(result.code, result.code === "source_rate_limited"
        ? Math.max(1, Math.ceil((result.until - Date.now()) / 1000)) : undefined);
    }
    const headers = assetHeaders(asset);
    if (asset.format) headers.append("Cache-Control", "no-transform");
    const tags = request.headers.get("If-None-Match")?.match(/(?:W\/)?"[^"\r\n]*"|\*/g) ?? [];
    const unchanged = tags.some(tag => tag === "*" || tag.replace(/^W\//, "") === headers.get("ETag")!.replace(/^W\//, ""));
    const deliver = (full: Response, result: "hit" | "miss_ok") => {
      report(result, unchanged ? 0 : asset.bytes);
      if (unchanged) {
        void discardBody(full);
        return new Response(null, { status: 304, headers });
      }
      const response = new Response(full.body, { headers });
      return asset.format ? unityResponse(request, response, asset.bytes) : response;
    };
    if (!asset.format && unchanged) return deliver(new Response(null), "hit");
    const read = async () => {
      const hit = await cache.match(key);
      if (hit && hit.headers.get("X-HR-Relay-Size") === String(asset.bytes)) return hit;
      if (hit) await discardBody(hit);
    };
    const hit = await read();
    if (hit) return deliver(hit, "hit");
    const fetchFull = () => fetch(source, {
      redirect: "manual", headers: { "Accept-Encoding": "identity" }, cf: { cacheTtl: 0 },
      signal: AbortSignal.timeout(30_000),
    });
    if (asset.format && asset.bytes > BUFFER_LIMIT) {
      const id = negativeKey.url;
      let pending = filling.get(id);
      if (!pending) {
        pending = (async (): Promise<SourceFailure | ArrayBuffer[]> => {
          const upstream = await fetchFull();
          const error = await upstreamFailure(upstream, cache, negativeKey);
          if (error) return error;
          if (!upstream.body) return { code: "source_unavailable", retry: 2 } as const;
          const hashes = await stageVerified(asset, upstream.body, cache, key);
          return typeof hashes === "string" ? { code: hashes } : hashes;
        })().finally(() => filling.delete(id));
        filling.set(id, pending);
      }
      const hashes = await pending;
      if (!Array.isArray(hashes)) return fail(hashes.code, hashes.retry);
      if (unchanged) return deliver(new Response(null), "miss_ok");
      const stored = await read();
      if (stored) return deliver(stored, "miss_ok");
      const replay = await fetchFull();
      if (replay.status !== 200 || !replay.body) {
        await discardBody(replay);
        return fail("source_unavailable", 2);
      }
      return deliver(new Response(verifiedReplay(replay.body, hashes)), "miss_ok");
    }
    const response = await fetchFull();
    const error = await upstreamFailure(response, cache, negativeKey);
    if (error) return fail(error.code, error.retry);
    if (response.body && asset.bytes > BUFFER_LIMIT) {
      return streamVerified(asset, response.body, cache, key, negativeKey, ctx, report);
    }
    const data = response.body ? await buffered(response.body.getReader(), asset.bytes) : (asset.bytes === 0 ? new Uint8Array() : null);
    if (!data || hex(await crypto.subtle.digest("SHA-256", data)) !== asset.hash) {
      if (!asset.format) await negative(cache, negativeKey, "hash_mismatch");
      return fail("hash_mismatch");
    }
    if (asset.format) {
      const check = validator(asset.format, asset.bytes);
      if (!(await check.consume(data)) || !check.complete) return fail("type_not_allowed");
    }
    ctx.waitUntil(cachePut(cache, key, cacheResponse(data, ONE_YEAR, { "X-HR-Relay-Size": String(asset.bytes) })));
    return deliver(new Response(data), "miss_ok");
  } catch {
    return fail("source_unavailable", 2);
  }
}
