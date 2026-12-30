import { getQueryParam } from "hono/utils/url";
import type { Env } from "./types";
import { writePublicKv } from "./public-kv-write";
import { isAdultTag } from "../shared/tag-catalog";
import { DEFAULT_PROVIDER } from './providers';


// 2026-11-24 D1 過載止血：公開榜單與標籤計數快取從 5 分鐘加長到 15 分鐘（排行版本號不變時才命中，下架等處置仍立即生效）
export const BOARD_TTL = 900;
export const boardCache = { namespace: "board-official-v4" };
interface Entry { body: string; expiresAt: number; revalidateAt?: number; recoveryUntil?: number }
interface Key { edge: Request; kv: string }

/** Only semantic query parameters enter the key; access and moderation are server-derived. */
export async function boardKey(
  raw: string,
  revision: number | `tag-counts-v2:${number}:${"projected"|"source"}` | `tag-frequency-projection-v1:${number}`,
  adult: boolean,
  locale?: string,
  proof?: number | {expiresAt?:number;excludedCardIds:readonly number[]},
  outage?: { duration: number; nov19Exposure: boolean; nov20Reexposure?: boolean; nov20PartialReexposure?: boolean; rankOutageKey?: string },
  sharedFirstScreen = false,
  gameTagRevision?: number,
  indexedCatalog = false,
  lockedTags: readonly string[] = [],
  profilePinIds?: readonly string[],
): Promise<Key> {
  const source = new URL(raw);
  const url = new URL(source.pathname, source.origin);
  const counts = source.pathname === "/v1/tags/counts";
  const fields = source.pathname === "/v1/cards"
    ? ["zone", "sort", "period", "q", "author", "limit", "offset", "cursor", "lang", "hide", "rating"]
    : counts ? ["zone", "hide", "rating"]
    // 成就榜與年度積分榜：榜別、期間、年度都會改變內容，少了它們幾種榜會共用同一份快取
    : source.pathname.startsWith("/v1/rankings/") ? ["zone", "board", "period", "year"]
    : ["zone", "sort", "q", "limit", "offset"];
  for (const field of fields) {
    const value = source.searchParams.get(field);
    if (value !== null) url.searchParams.set(field, value);
  }
  if (source.pathname === "/v1/cards") {
    const rawFandom = getQueryParam(raw, "fandom");
    const fandom = typeof rawFandom === "string" ? rawFandom.trim() : undefined;
    if (fandom) url.searchParams.set("fandom", fandom);
    // Old candidate keys could contain results for any fandom.
    url.searchParams.set("_board_candidates_v2", "1");
    const language = locale ?? source.searchParams.get("lang") ?? "zh";
    url.searchParams.set("lang", ["en", "ja", "ko"].find(value => language.startsWith(value)) ?? "zh");
    if (getQueryParam(raw, "game") === "1") {
      url.searchParams.set("game", "1");
      for (const tag of [...new Set(source.searchParams.getAll("gtag"))].sort()) url.searchParams.append("gtag", tag);
      if (gameTagRevision !== undefined) url.searchParams.set("_game_tags", String(gameTagRevision));
    }
  }
  if (source.pathname === "/v1/cards" || counts) {
    // 沒開成人內容的人用成人類型篩選時伺服器當作沒選（index.ts tagFilters）：鍵也不帶它，
    // 否則上線前用那個類型篩過的舊候選，會被當成「沒篩」的結果讀出來寫進首頁的快取
    const effective = source.searchParams.getAll("tag").map(t => t.trim()).filter(t => t && (adult || !isAdultTag(t)));
    for (const tag of [...new Set(effective)].sort()) {
      url.searchParams.append("tag", tag);
    }
  }
  url.searchParams.set("_host", DEFAULT_PROVIDER);
  url.searchParams.set("_access", adult ? "adult" : "general");
  url.searchParams.set("_moderation", String(revision));
  if (indexedCatalog) url.searchParams.set("_catalog", "indexed-v1");
  if (lockedTags.length) url.searchParams.set("_locked", lockedTags.join(","));
  if (profilePinIds?.length) url.searchParams.set("_profile_pins", profilePinIds.join(","));
  const proofExpiresAt = typeof proof === 'number' ? proof : proof?.expiresAt;
  const excludedCardIds = typeof proof === 'object' ? proof.excludedCardIds : [];
  if (proofExpiresAt !== undefined) url.searchParams.set("_proof", String(proofExpiresAt));
  if (excludedCardIds.length) url.searchParams.set("_proof_exclusions", JSON.stringify(excludedCardIds));
  if (outage) url.searchParams.set("_dailyRankExtension", String(outage.duration));
  if (outage?.nov19Exposure) url.searchParams.set("_nov19OutageExposure", "1");
  if (outage?.nov20Reexposure) url.searchParams.set("_nov20OutageReexposure", "1");
  if (outage?.nov20PartialReexposure) url.searchParams.set("_nov20PartialReexposure", "1");
  if (outage?.rankOutageKey !== undefined) url.searchParams.set("_rankOutage", outage.rankOutageKey);
  if (sharedFirstScreen) {
    // The candidate query uses the same budget regardless of response locale or first-page size.
    for (const field of ["lang", "limit", "offset"]) url.searchParams.delete(field);
    url.searchParams.set("_projection", "first-screen-v1");
  }
  return keyFor(url, excludedCardIds.length > 0);
}

export function verifiedListKey(raw: string, revision: number | "last-verified", scope: {
  locale: string; sort: string; limit: number; zone?: string; author?: string; period?: string;
  tagGroups: string[][]; excludeTags?: string[]; lockedTags?: readonly string[]; rating?: string; gameOnly?: boolean;
  gameTags?: number[]; gameTagRevision?: number; indexedCatalog?: boolean;
}, rankOutageKey?: string): Promise<Key> {
  const source = new URL(raw);
  const url = new URL(source.pathname, source.origin);
  const groups = [...new Set(scope.tagGroups.map(group => JSON.stringify([...group].sort())))].sort();
  // The key describes the effective public result. The handler binds the
  // cached next cursor to each caller's original URL before returning it.
  // Older verified pages could have been built from the same mixed candidates.
  if (scope.indexedCatalog) url.searchParams.set("_catalog", "indexed-v1");
  if (scope.lockedTags?.length) url.searchParams.set("_locked", scope.lockedTags.join(","));
  url.searchParams.set("_verified_board_v3", JSON.stringify([
    revision, scope.locale, scope.sort, scope.limit, scope.zone, scope.author, scope.period,
    groups, [...(scope.excludeTags ?? [])].sort(), scope.rating,
    ...(scope.gameOnly ? [true, scope.gameTags ?? [], scope.gameTagRevision ?? 0] : []),
  ]));
  if (rankOutageKey !== undefined) url.searchParams.set("_rankOutage", rankOutageKey);
  return keyFor(url);
}

async function keyFor(url: URL, opaque = false): Promise<Key> {
  // No bearer, cookie or viewer identity is stored in either cache.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url.toString()));
  const hash = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, "0")).join("");
  const edge = opaque ? new URL(`/__public-discovery-cache/${hash}`, url.origin) : url;
  return { edge: new Request(edge), kv: `${boardCache.namespace}:${hash}` };
}

export function discoveryCacheKey(raw: string, revision: number, expiresAt: number, scope: readonly unknown[]): Promise<Key> {
  const source = new URL(raw);
  const url = new URL(source.pathname, source.origin);
  url.searchParams.set("_discovery_v1", JSON.stringify([DEFAULT_PROVIDER, revision, expiresAt, ...scope]));
  return keyFor(url, true);
}

const FIRST_SCREEN_PARAMS = new Set(["zone", "sort", "author", "limit", "offset", "lang"]);
const FIRST_SCREEN_SORTS = new Set(["hot", "top", "day", "week", "month", "new", "updated"]);
const VERIFIED_LIST_PARAMS = new Set([...FIRST_SCREEN_PARAMS, "tag", "hide", "rating", "period", "nsfw", "game", "gtag"]);
const VERIFIED_LIST_SORTS = new Set([...FIRST_SCREEN_SORTS, "score", "favorites"]);

export function supportsSharedFirstScreen(requestUrl: string): boolean {
  const params = new URL(requestUrl).searchParams;
  return [...params.keys()].every(name => FIRST_SCREEN_PARAMS.has(name)) &&
    FIRST_SCREEN_SORTS.has(params.get("sort") ?? "hot");
}

export function publicResponseCacheTtl(raw: string | undefined, max: number): number {
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, max) : 0;
}

export function listResponseCacheTtl(requestUrl: string, raw: string | undefined): number {
  const ttl = publicResponseCacheTtl(raw, 300);
  if (!ttl) return 0;
  const params = new URL(requestUrl).searchParams;
  return Number(params.get("offset")) === 0 && VERIFIED_LIST_SORTS.has(params.get("sort") || "hot") &&
    [...params.keys()].every(name => VERIFIED_LIST_PARAMS.has(name)) ? ttl : 0;
}

function live(value: unknown): value is Entry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Entry;
  return typeof entry.body === "string" && Number.isFinite(entry.expiresAt) && entry.expiresAt > Date.now();
}

async function storeEdge(key: Key, entry: Entry): Promise<void> {
  const ttl = Math.floor((entry.expiresAt - Date.now()) / 1000);
  if (ttl <= 0) return;
  const cache = await caches.open(boardCache.namespace);
  await cache.put(key.edge, new Response(JSON.stringify(entry), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` },
  }));
}

/** Internal cache only. The handler must verify access before returning any cached data. */
export async function readBoardCache(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, key: Key, edgeOnly = false): Promise<{ body: string; layer: "edge" | "kv"; revalidateAt?: number; recoveryUntil?: number } | null> {
  try {
    const hit = await (await caches.open(boardCache.namespace)).match(key.edge);
    const entry: unknown = hit ? await hit.json() : null;
    if (live(entry)) return {
      body: entry.body, layer: "edge",
      ...(Number.isFinite(entry.revalidateAt) ? { revalidateAt: entry.revalidateAt } : {}),
      ...(Number.isFinite(entry.recoveryUntil) ? { recoveryUntil: entry.recoveryUntil } : {}),
    };
  } catch { console.warn("Board edge cache read unavailable"); }
  if (edgeOnly) return null;
  try {
    const entry: unknown = await env.CACHE.get(key.kv, "json");
    if (live(entry)) {
      ctx.waitUntil(storeEdge(key, entry).catch(() => { console.warn("Board edge cache write unavailable"); }));
      return { body: entry.body, layer: "kv" };
    }
  } catch { console.warn("Board KV cache read unavailable"); }
  return null;
}

/**
 * opts.edgeOnly：只進邊緣快取、不寫 KV。打字時的建議與候選查詢幾乎每個前綴都是一次 miss，
 * 每次都寫 KV 會把寫入額度燒在沒人會再讀的鍵上；邊緣快取夠擋住同一個人連打的重複請求。
 */
export function writeBoardCache(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, key: Key, body: string, opts: { edgeOnly?: boolean; expiresAt?: number; ttlSeconds?: number; revalidateAt?: number; recoveryUntil?: number } = {}): Promise<void> {
  const ttlSeconds = opts.ttlSeconds ?? BOARD_TTL;
  const expiresAt = Math.min(Date.now() + ttlSeconds * 1000, opts.expiresAt ?? Infinity);
  const entry: Entry = { body, expiresAt, revalidateAt: opts.revalidateAt, recoveryUntil: opts.recoveryUntil };
  const pending = Promise.all([
    storeEdge(key, entry).catch(() => { console.warn("Board edge cache write unavailable"); }),
    ...(opts.edgeOnly ? [] : [writePublicKv(env.CACHE, key.kv, {
      content: body, payload: JSON.stringify(entry), expiresAt: entry.expiresAt, expirationTtl: Math.max(60, ttlSeconds),
    })
      .catch(() => { console.warn("Board KV cache write unavailable"); })]),
  ]).then(() => {});
  ctx.waitUntil(pending);
  return pending;
}

type DiscoveryCacheResult = { body: string; layer: "edge" | "kv" | "origin"; cacheMs: number; queryMs?: number };
type DiscoveryCacheOutcome = "hit" | "miss" | "coalesced";
const discoveryFills = new Map<string, Promise<DiscoveryCacheResult>>();

/** Share one lookup and fill in this isolate until the edge write settles. */
export function readOrFillDiscoveryCache(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  key: Key,
  expiry: { expiresAt: number; ttlSeconds: number },
  load: () => Promise<string>,
  record: (outcome: DiscoveryCacheOutcome) => void,
): Promise<DiscoveryCacheResult> {
  const inFlight = discoveryFills.get(key.kv);
  if (inFlight) {
    record("coalesced");
    return inFlight;
  }
  // Only the producer touches request-bound D1 and Cache API objects.
  const settled = Promise.withResolvers<DiscoveryCacheResult>();
  discoveryFills.set(key.kv, settled.promise);
  ctx.waitUntil((async () => {
    try {
      const started = performance.now();
      const hit = await readBoardCache(env, ctx, key, true);
      const cacheMs = performance.now() - started;
      record(hit ? "hit" : "miss");
      if (hit) {
        settled.resolve({ ...hit, cacheMs });
        return;
      }
      const queryStarted = performance.now();
      const body = await load();
      const queryMs = performance.now() - queryStarted;
      const saved = writeBoardCache(env, ctx, key, body, { ...expiry, edgeOnly: true });
      settled.resolve({ body, layer: "origin", cacheMs, queryMs });
      await saved;
    } catch (error) {
      settled.reject(error);
    } finally {
      discoveryFills.delete(key.kv);
    }
  })());
  return settled.promise;
}
