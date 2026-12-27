/**
 * device.<站台>：會用到裝置權限的卡在這裡玩。這個網域只有遊玩頁、登入與它們要用的資料，其他一律 404。
 *
 * - 頁面：帶 shared/device-policy.ts 的規則；不進共用快取，也不拿舊的驗證碼回 304（舊副本可能沒有這些標頭）。
 * - 資料：只給程式讀，不能當成網頁或框架打開。
 * - /assets/：只有檔案本身或 304。轉址會讓瀏覽器不再比對路徑，所以連轉址都不回。
 *
 * 不經過 Worker 的靜態檔由 web/dist/_headers 帶同一份規則（web/build/llms-docs.ts）。
 * 遊玩頁多用到一組資料時，在 SITE_DATA 加；沒加會是 404，看 device_host 這個計數。
 */
import { DEVICE_PERMISSIONS, devicePolicy } from "../shared/device-policy";
import { FORGET_PATH } from "../shared/device-bridge";
import { deviceRootOf, pairedOrigin } from "../shared/site-hosts";

const PAGE = /^\/(?:[1-9]\d{0,11}\/?|login|auth\/callback|auth\/route\/(?:issue|complete))$/;
const PREPARE = "/auth/route/prepare";
const SITE_DATA = new Set(["auth", "authors", "card-events", "cards", "comments", "e", "maintenance", "me", "providers", "push", "region", "share", "short-links", "site-notice", "workshops"]);
const API_DATA = "/arkolink-api/open/v1/";
const ODD = /%2f|%5c|%2e|%25|\\|\/\/|\/\.{1,2}(?:\/|$)/i;
const OPENED = new Set(["document", "iframe", "frame", "object", "embed"]);

export type DeviceAnswer = "page" | "data" | "asset" | "handoff" | "refused";

function answerOf(path: string): DeviceAnswer {
  if (ODD.test(path)) return "refused";
  if (path === PREPARE) return "handoff";
  if (PAGE.test(path)) return "page";
  if (path.startsWith("/assets/")) return "asset";
  if (path.startsWith(API_DATA)) return "data";
  const site = /^\/v1\/([a-z-]+)(?:\/|$)/.exec(path);
  return site && SITE_DATA.has(site[1]!) ? "data" : "refused";
}

const refuse = () => new Response("not found", {
  status: 404,
  headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
});

function sealed(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", "sandbox");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * 主站與它的 device. 有一邊登出時，那一邊的頁面叫對面這個網址：對面這個瀏覽器的登入也結束。
 * 兩邊各自直接登入過時，伺服器不知道它們是同一個人的，只有瀏覽器帶著對面的 cookie 來才對得上。只收成對的那個來源。
 */
export async function forgetPair(request: Request, serve: (request: Request) => Promise<Response>): Promise<Response | null> {
  const { origin } = new URL(request.url);
  if (request.method !== "POST" || request.headers.get("Origin") !== pairedOrigin(origin)) return null;
  const headers = new Headers({ Origin: origin, "Content-Type": "application/json", "X-Hearthroom-Request": "1" });
  for (const name of ["Cookie", "CF-Connecting-IP"]) { const value = request.headers.get(name); if (value) headers.set(name, value); }
  const out = await serve(new Request(`${origin}/v1/auth/logout`, { method: "POST", headers, body: "{}" }));
  const done = new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (out.ok) for (const cookie of out.headers.getSetCookie()) done.headers.append("Set-Cookie", cookie);
  return done;
}

export async function serveDeviceHost(
  request: Request, serve: (request: Request) => Promise<Response>, count: (answer: DeviceAnswer) => void = () => {},
): Promise<Response> {
  const url = new URL(request.url);
  const root = deviceRootOf(url.hostname)!;
  const opened = request.headers.get("Sec-Fetch-Dest") ?? "";
  const answer = answerOf(url.pathname);
  const no = () => { count("refused"); return refuse(); };

  if (answer === "refused") return no();
  if (url.pathname === FORGET_PATH) {
    const done = await forgetPair(request, serve);
    if (!done) return no();
    count("data");
    // 這個網域存在瀏覽器裡的草稿與聊天快取也清掉；cookie 不能用這個標頭清，會連主站一起。
    done.headers.set("Clear-Site-Data", '"storage"');
    return sealed(done);
  }
  if (answer === "page") {
    if ((request.method !== "GET" && request.method !== "HEAD") || (OPENED.has(opened) && opened !== "document")) return no();
    const fresh = new Request(request);
    for (const name of ["If-None-Match", "If-Modified-Since"]) fresh.headers.delete(name);
    const page = await serve(fresh);
    const headers = new Headers(page.headers);
    headers.set("Content-Security-Policy", devicePolicy(root));
    headers.set("Permissions-Policy", DEVICE_PERMISSIONS);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("Cache-Control", "private, no-store");
    for (const name of ["ETag", "Last-Modified"]) headers.delete(name);
    count("page");
    return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
  }
  if (answer === "handoff") {
    if (OPENED.has(opened) && opened !== "document") return no();
    count("handoff");
    const step = await serve(request);
    return step.status >= 300 && step.status < 400 ? step : sealed(step);
  }
  if (OPENED.has(opened)) return no();
  const found = await serve(request);
  if (answer === "asset") {
    const page = (found.headers.get("Content-Type") ?? "").includes("text/html");
    if ((found.status !== 200 && found.status !== 304) || page) return no();
    return sealed(found);
  }
  // 即時連線的回應要原樣交回，重包一次連線就斷了。
  if (found.status === 101) return found;
  // 這一類只有資料，沒有腳本。
  const script = /script/i.test(found.headers.get("Content-Type") ?? "");
  return script || (found.status >= 300 && found.status < 400 && found.status !== 304) ? no() : sealed(found);
}
