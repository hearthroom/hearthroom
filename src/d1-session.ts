import { getPath } from "hono/utils/url";
import { moderationVisibilityEnabled } from "./moderation-v2";
import type { Env } from "./types";

/**
 * D1 讀取複寫：每個請求開一個工作階段，讀取就近走複本，寫入照樣回主庫。
 *
 * 為什麼要：主庫在美西（WNAM），Worker 在使用者最近的節點跑。台灣進來的請求每查一次 D1
 * 就橫渡一次太平洋（約 200 ms），開卡前 session → token → cards → platforms 一串實測 5 s 多
 * （2026-09-26）。複本在亞洲就近，只讀查詢不必過海。
 *
 * 一致性：
 * - 同一個工作階段內是先後一致的：寫過之後的讀取一定看得到那筆寫入（D1 保證）。
 * - 跨請求靠 bookmark：寫入類請求回應時把 bookmark 放進 cookie，同一個瀏覽器的下一個請求
 *   帶著它開工作階段，複本追到那個點之前不會回答——自己剛寫的東西自己一定讀得到。
 * - 別的裝置剛寫的東西，複本可能晚幾秒才看到。
 *
 * 哪些請求從主庫開始（first-primary）：
 * - 寫入類方法（POST/PUT/PATCH/DELETE）：很多是「先讀檢查、再寫」，舊讀會讓檢查失準。
 *   例外是 /v1/auth/session 與 /v1/auth/token：兩支都是開卡必經、查詢最多的，而且只讀為主；
 *   token 換發前自己會先確認手上那份是最新的（見 account-auth.ts delegatedAccess）。
 * - /auth/*（登入回呼）與 /internal/*（伺服器對伺服器，沒有 cookie 可帶 bookmark）。
 *
 * 資料庫沒開讀取複寫時，工作階段的查詢全部照舊走主庫，行為與改動前相同。
 */
export const BOOKMARK_COOKIE = "hr_d1b";
/** 複本延遲通常在秒級；bookmark 只需要撐到複本追上，留寬一點。 */
const BOOKMARK_MAX_AGE = 300;
// D1 的 bookmark 是十六進位欄位以連字號串起來。格式不對的就不拿去開工作階段。
const BOOKMARK_RE = /^[0-9a-f]+(?:-[0-9a-f]+){1,15}$/i;
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const READ_MOSTLY_POSTS = new Set(["/v1/auth/session", "/v1/auth/token"]);
// Author CAS and an operation's absence must not be inferred from a lagging replica.
// Operation recovery may also finalize a previously accepted command in D1.
const AUTHOR_VISIBILITY = /^\/v1\/me\/cards\/[^/]+\/(?:author-reference|visibility(?:\/operations\/[^/]+)?|publication\/operations\/[^/]+)$/;
const AUTHOR_HTML_PROFILE = /^\/(?:(?:zh-Hans|en|ja|ko)\/)?authors\/[^/]+\/?$/;
const PUBLIC_AGGREGATE_PATHS = new Set(["/v1/tags", "/v1/tags/counts", "/v1/fandoms", "/v1/authors", "/v1/suggest"]);

export const isPublicAggregatePath = (pathname: string): boolean => PUBLIC_AGGREGATE_PATHS.has(pathname);

export function startsAtPrimary(method: string, path: string): boolean {
  // A saved anonymity choice must apply to every viewer immediately, not only
  // the writer's bookmark session. Recovery receipts must also be authoritative.
  if (/^\/v1\/(?:me\/leaderboard-privacy(?:\/|$)|cards\/[^/]+\/leaderboard(?:\/|$))/.test(path)) return true;
  // A scrape must not observe counters moving backwards across D1 replicas.
  if (path === "/metrics" || path.startsWith("/auth/") || path.startsWith("/internal/")) return true;
  // A revocation or proposal decision can originate on another device.
  if (path === "/v1/review/me" || path === "/v1/me/header-summary" ||
      /^\/v1\/moderation\/(?:capabilities|proposals|card-reports|room-reports|cards\/[^/]+\/detail)(?:\/|$)/.test(path)) return true;
  if (AUTHOR_VISIBILITY.test(path) || path === "/v1/review/cards/deleted") return true;
  // A lagging visibility revision must not select a proof for an old catalog.
  if (isPublicAggregatePath(path) || AUTHOR_HTML_PROFILE.test(path)) return true;
  // Same for follow visibility: a count or list the author just hid must not come back from a lagging replica.
  if (/^\/v1\/(?:authors(?:\/[^/]+(?:\/(?:following|followers))?)?|me\/(?:followers|following-list))$/.test(path)) return true;
  if (READ_METHODS.has(method)) return false;
  return !(method === "POST" && READ_MOSTLY_POSTS.has(path));
}

/** 寫入類請求與登入回呼的回應要帶回 bookmark，讓下一個請求讀得到這次寫的東西。 */
function returnsBookmark(method: string, path: string): boolean {
  return !READ_METHODS.has(method) || path.startsWith("/auth/") || AUTHOR_VISIBILITY.test(path);
}

export function bookmarkFrom(request: Request): string | null {
  const cookie = request.headers.get("Cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== BOOKMARK_COOKIE) continue;
    const value = rest.join("=");
    return BOOKMARK_RE.test(value) && value.length <= 512 ? value : null;
  }
  return null;
}

function openSession(db: D1Database, constraint: string): D1DatabaseSession {
  try {
    return db.withSession(constraint);
  } catch {
    // bookmark 被拒（格式對但不是這個資料庫的、或已過期）：退回不限制，照常服務。
    return db.withSession("first-unconstrained");
  }
}

export function withD1Session(request: Request, env: Env): { env: Env; finish(response: Response): Response } {
  // 沒有工作階段 API 的 D1（舊的本機模擬器、自架分叉包的一層 DB）就照舊直接用。
  if (typeof env.DB?.withSession !== "function") return { env, finish: (response) => response };
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = getPath(request);
  // Public list revisions and their rows share a regular session so replicas
  // can serve the reads and an author's write bookmark can still fence them.
  // CLI commands are separate processes. Their reads must see the preceding
  // claim, transfer, or review decision without a browser bookmark.
  const managedReview = url.searchParams.get("lane") === "new" &&
    (path === "/v1/review/queue" || /^\/v1\/review\/[^/]+\/detail$/.test(path));
  const refreshedQueue = path === "/v1/review/queue" && url.searchParams.get("refreshCounts") === "1";
  const publicVisibility = moderationVisibilityEnabled(env) &&
    (path === "/v1/landing/cards" || /^\/v1\/cards(?:\/|$)/.test(path));
  // The legacy bell can change the locale on GET without returning a bookmark.
  // A stale equality check could otherwise miss a quick change back.
  const localePoll = path === "/v1/me/community/notifications/summary" && url.searchParams.has("lang");
  // 存檔寫入的回應沒送到時，頁面重讀這一格確認有沒有寫成；複本慢一步會被當成沒寫成。
  // 那次寫入的 bookmark 也跟著回應丟了，由這次重讀補上，接著重開卡片才不會又讀到舊的複本。
  const saveReread = url.searchParams.get("fresh") === "1" && /^\/v1\/me\/cards\/[^/]+\/saves$/.test(path);
  const primary = startsAtPrimary(method, path) || saveReread || publicVisibility || managedReview || refreshedQueue || localePoll;
  const constraint = primary
    ? "first-primary"
    : (bookmarkFrom(request) ?? "first-unconstrained");
  // Only caller-supplied bookmarks can be invalid. Never fall back to a replica for a primary read.
  const session = primary ? env.DB.withSession("first-primary") : openSession(env.DB, constraint);
  // 工作階段只有 prepare／batch／getBookmark；這個 repo 從不對 DB 呼叫其他方法，所以直接頂替。
  const scoped: Env = {
    ...env,
    DB: session as unknown as D1Database,
    observePublicListPlacement: !primary && method === "GET" && path === "/v1/cards",
  };
  return {
    env: scoped,
    finish(response) {
      if (!(saveReread || returnsBookmark(method, url.pathname)) || response.status === 101) return response;
      const bookmark = session.getBookmark();
      if (!bookmark || !BOOKMARK_RE.test(bookmark)) return response;
      const out = new Response(response.body, response);
      out.headers.append("Set-Cookie", `${BOOKMARK_COOKIE}=${bookmark}; Path=/; Max-Age=${BOOKMARK_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`);
      return out;
    },
  };
}
