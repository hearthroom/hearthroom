import { isSiteNoticeActive, parseSiteNotice, SITE_NOTICE_KEY, type SiteNotice } from "../shared/site-notice";
import { bumpOp } from "./ops-metrics";
import { d1ReadFailure } from "./work-read-failures";

const headers = { "Cache-Control": "no-store" };
const CACHE_NAME = "hearthroom-site-notice-v1";
const CACHE_PREFIX = "https://sukisuki.ai/.well-known/hearthroom-cache/site-notice/";
const FRESH_SECONDS = 60;
const RETAIN_SECONDS = 24 * 60 * 60;
const RETRY_SECONDS = 15;

type CacheKey = "snapshot" | "retry";
type Snapshot = { notice: SiteNotice | null; freshUntil: number };

async function readCache<T>(cache: Cache | undefined, key: CacheKey): Promise<T | undefined> {
  return cache?.match(CACHE_PREFIX + key)
    .then(hit => hit?.json<T>()).catch(() => undefined);
}

async function writeCache(cache: Cache | undefined, key: CacheKey, value: unknown, seconds: number): Promise<void> {
  await cache?.put(CACHE_PREFIX + key, Response.json(value, {
    headers: { "Cache-Control": `max-age=${seconds}` },
  })).catch(() => undefined);
}

async function refreshNotice(binding: D1Database) {
  let value: string | null;
  try {
    const primary = typeof binding.withSession === "function" ? binding.withSession("first-primary") : binding;
    // LIMIT 1 distinguishes this route's refreshes from other settings in D1 Query Insights.
    value = await primary.prepare("SELECT value FROM community_settings WHERE key=? LIMIT 1")
      .bind(SITE_NOTICE_KEY).first<string>("value");
  } catch (error) {
    return { outcome: d1ReadFailure(error, true) } as const;
  }
  try {
    return { outcome: "ok", notice: value === null ? null : parseSiteNotice(JSON.parse(value)) } as const;
  } catch {
    return { outcome: "invalid_config" } as const;
  }
}

function activeNotice(notice: SiteNotice | null): SiteNotice | null {
  return notice && isSiteNoticeActive(notice) ? notice : null;
}

export async function siteNoticeResponse(binding: D1Database, metricsDb: D1Database, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const cache = await caches.open(CACHE_NAME).catch(() => undefined);
  const snapshot = await readCache<Snapshot>(cache, "snapshot");
  if (snapshot && Date.now() < snapshot.freshUntil) {
    return Response.json({ notice: activeNotice(snapshot.notice) }, { headers });
  }

  const retryAt = await readCache<number>(cache, "retry");
  if (retryAt === undefined || Date.now() >= retryAt) {
    const result = await refreshNotice(binding);
    ctx.waitUntil(bumpOp(metricsDb, "site_notice", "refresh", result.outcome));
    if (result.outcome === "ok") {
      // Keep the validated schedule so start/end boundaries still apply on cache hits.
      await writeCache(cache, "snapshot", {
        notice: result.notice, freshUntil: Date.now() + FRESH_SECONDS * 1000,
      }, RETAIN_SECONDS);
      return Response.json({ notice: activeNotice(result.notice) }, { headers });
    }
    ctx.waitUntil(bumpOp(metricsDb, "site_notice", "status", "error"));
    console.warn("Site notice refresh failed", result.outcome);
    // A failed refresh cannot overwrite or extend the last successful snapshot.
    await writeCache(cache, "retry", Date.now() + RETRY_SECONDS * 1000, RETRY_SECONDS);
  }

  const notice = activeNotice(snapshot?.notice ?? null);
  ctx.waitUntil(bumpOp(metricsDb, "site_notice", "status", notice ? "stale" : "empty"));
  return Response.json({ notice }, { headers });
}
