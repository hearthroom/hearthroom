/**
 * 組件庫開給所有人之後的讀取保護（任務 2026-12-24-component-library-entry）。
 *
 * 共用快取：不在遊戲測試名單、也沒開成人內容的人看到的目錄完全一樣，不論有沒有登入，所以共用一份。
 * 鍵由伺服器算出的條件組成，不含身分；名單內與成人版不讀也不寫這份。
 * 60 秒與 README 圖片的封鎖檢查一致：下架或封鎖後，名單外的人最多晚一分鐘看到。
 * 只放邊緣、不寫 KV：鍵裡有使用者給的條件，寫 KV 等於讓任何人花我們的寫入額度。
 */
import type { Context } from "hono";
import { clientIp } from "./client-ip";
import { bumpOp } from "./ops-metrics";
import { HttpError, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;
type Read = "list" | "detail" | "source" | "media";
export const componentCache = { namespace: "hr-component-catalog-v1" };
const JSON_TTL = 60;

export function countComponentRead(c: Ctx, read: Read, outcome: "hit" | "miss" | "limited"): void {
  c.executionCtx.waitUntil(bumpOp(c.env.DB, "component_catalog", read, outcome).catch(() => {}));
}

/** 沒命中快取、要查 D1 之前先過這裡。限流器本身壞了就放行。 */
export async function componentReadGate(c: Ctx, read: Read): Promise<void> {
  const ip = clientIp(c.req.raw);
  const allowed = !ip || !c.env.COMPONENT_READ_LIMIT
    || await c.env.COMPONENT_READ_LIMIT.limit({ key: ip }).then(({ success }) => success, () => true);
  countComponentRead(c, read, allowed ? "miss" : "limited");
  if (allowed) return;
  c.header("Retry-After", "60");
  throw new HttpError(429, "rate_limited");
}

export const componentCacheKey = (parts: readonly unknown[]) =>
  new Request(`https://component-catalog.internal/?${new URLSearchParams({ k: JSON.stringify(parts) })}`);

export async function readComponentCache(key: Request): Promise<Response | undefined> {
  try { return await (await caches.open(componentCache.namespace)).match(key); } catch { return undefined; }
}

export async function writeComponentCache(key: Request, response: Response): Promise<void> {
  try { await (await caches.open(componentCache.namespace)).put(key, response); } catch { /* 沒存到就下次再讀一次 */ }
}

/** key 是 null 表示這個人的版本不能共用（或條件不值得存），直接讀。 */
export async function sharedComponentRead<T>(c: Ctx, read: Read, key: readonly unknown[] | null, load: () => Promise<T>): Promise<T> {
  const request = key && componentCacheKey([read, ...key]);
  const hit = request && await readComponentCache(request);
  if (hit) {
    countComponentRead(c, read, "hit");
    return hit.json<T>();
  }
  await componentReadGate(c, read);
  const value = await load();
  if (request) c.executionCtx.waitUntil(writeComponentCache(request, Response.json(value, { headers: { "Cache-Control": `public, max-age=${JSON_TTL}` } })));
  return value;
}
