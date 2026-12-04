/**
 * 沙箱子網域（c<roleId>.hearthroom.club）：只出殼頁與它的 js/css、補 CSP 與 frame-ancestors；其餘 404。
 * 殼沒建進資源層（拿到主站的 index.html）時回 503，不讓主站的頁冒充殼。
 */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { envWithAssets } from "./helpers";
import { isSandboxHost, sandboxRoleIdOf } from "../src/sandbox";
import { isSelfHost } from "../src/site";
import { SANDBOX_PARENT_ORIGINS } from "../shared/site-hosts";

const SHELL = "<!doctype html><html><head><title>chat sandbox</title></head><body><div id=\"app\"></div></body></html>";
// 真資源層對 /sandbox/index.html 回 3xx 到 /sandbox/，所以殼頁只掛在目錄路徑上；index.html 路徑故意給 302，
// Worker 若走錯路徑就會拿到非 200 而 503。
const testEnv = envWithAssets({
  "/sandbox/index.html": new Response(null, { status: 302, headers: { location: "/sandbox/" } }),
  "/sandbox/": new Response(SHELL, { headers: { "content-type": "text/html; charset=utf-8", etag: '"x"' } }),
  "/sandbox/sandbox.js": new Response("console.log(1)", { headers: { "content-type": "text/javascript; charset=utf-8" } }),
  "/sandbox/sandbox.css": new Response("body{}", { headers: { "content-type": "text/css; charset=utf-8" } }),
  "/sandbox/sandbox-zh.js": new Response("window.__msDisplayScript={}", { headers: { "content-type": "text/javascript; charset=utf-8" } }),
});

async function get(url: string, e = testEnv) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("沙箱子網域", () => {
  it("判式：c<roleId>.hearthroom.club 算沙箱主機、也算自己人；主站與別的子網域不算", () => {
    expect(isSandboxHost("c320396.hearthroom.club")).toBe(true);
    expect(sandboxRoleIdOf("c320396.hearthroom.club")).toBe("320396");
    expect(isSandboxHost("hearthroom.club")).toBe(false);
    expect(isSandboxHost("www.hearthroom.club")).toBe(false);
    expect(isSandboxHost("c1.evil.test")).toBe(false);
    expect(isSelfHost("c1.hearthroom.club")).toBe(true);
  });

  it("/sandbox/ 出殼頁並補 CSP、frame-ancestors、no-cache；js/css 帶自己的 content-type", async () => {
    const page = await get("https://c1.hearthroom.club/sandbox/");
    expect(page.status).toBe(200);
    expect((await get("https://c1.hearthroom.club/sandbox/index.html")).status).toBe(200);
    expect(await page.text()).toContain("<title>chat sandbox</title>");
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("connect-src 'self' https://assets.harperharbor.com https://assets.arkolink.com;");
    // Safari 的開場 Blob 會沿用殼的 frame-ancestors，包含它的直屬上層（這張卡的殼）。
    expect(csp.split("; ").find(directive => directive.startsWith("frame-ancestors ")))
      .toBe(`frame-ancestors 'self' ${SANDBOX_PARENT_ORIGINS.join(" ")}`);
    for (const origin of ["https://sukisuki.ai", "https://sukisuki.chat", "https://play.hearthroom.club"]) expect(csp).toContain(origin);
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval' https:");
    // No additional response policy may deny the host iframe's sharing/write delegation.
    expect(page.headers.get("permissions-policy")).toBeNull();
    expect(csp).not.toMatch(/(?:^|; )sandbox(?: |;|$)/);
    expect(page.headers.get("cache-control")).toBe("no-cache");
    expect(page.headers.get("etag")).toBe('"x"');
    const js = await get("https://c1.hearthroom.club/sandbox/sandbox.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(js.headers.get("content-security-policy")).toContain("frame-ancestors");
    // 部署後不能配到舊殼：js/css 也每次重新驗證
    expect(js.headers.get("cache-control")).toBe("no-cache");
    const css = await get("https://c1.hearthroom.club/sandbox/sandbox.css");
    expect(css.headers.get("content-type")).toContain("css");
    // 簡繁字典：殼只在玩家介面語言需要轉時才載，同樣補標頭、每次重新驗證
    const zh = await get("https://c1.hearthroom.club/sandbox/sandbox-zh.js");
    expect(zh.status).toBe(200);
    expect(zh.headers.get("content-type")).toContain("javascript");
    expect(zh.headers.get("cache-control")).toBe("no-cache");
  });

  it("沙箱子網域上其餘路徑一律 404：主站不在別的源上多一個鏡像", async () => {
    for (const path of ["/", "/cards/x", "/v1/cards", "/assets/a.js", "/sandbox/other.js"]) {
      expect((await get(`https://c1.hearthroom.club${path}`)).status, path).toBe(404);
    }
  });

  it("殼沒建進資源層（SPA 回退給了主站的 index.html）→ 503，不把主站頁當殼出去", async () => {
    const spa = envWithAssets({ "/sandbox/": new Response("<!doctype html><title>Hearthroom</title>", { headers: { "content-type": "text/html" } }), "/sandbox/sandbox.js": new Response("<!doctype html>", { headers: { "content-type": "text/html" } }) });
    expect((await get("https://c1.hearthroom.club/sandbox/", spa)).status).toBe(503);
    expect((await get("https://c1.hearthroom.club/sandbox/sandbox.js", spa)).status).toBe(503);
  });

  // 主站上的同源殼是本機開發與非 DNS 標籤 roleId 的退路（宿主用不透明 iframe 嵌）。它跟主站同源：
  // 別的網站直接嵌它、送一份帶腳本的規則進去，作者腳本就在主站的源上跑，讀得到登入令牌。
  // 標頭的 sandbox 指令讓它無論怎麼被打開都是不透明源，frame-ancestors 只許主站自己嵌。
  it("主站網域上的 /sandbox/ 一律是不透明源、只許主站自己嵌", async () => {
    for (const url of ["https://hearthroom.club/sandbox/", "https://play.sukisuki.ai/sandbox/sandbox.js"]) {
      const res = await get(url);
      expect(res.status).toBe(200);
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toMatch(/(^|; )sandbox allow-scripts allow-forms allow-modals allow-downloads(;|$)/);
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).not.toContain("frame-ancestors https:");
    }
    expect((await get("https://hearthroom.club/sandbox/other")).status).toBe(404);
  });
});

it("validates the current shell before returning a bodyless 304 for matching weak/list ETags", async () => {
  for (const tag of ['"x"', 'W/"x"', '"old", W/"x"', '*']) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://c1.hearthroom.club/sandbox/", {headers: {"If-None-Match": tag}}), testEnv, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe('"x"');
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  }
});

it("does not reuse a stale shell or mask the SPA fallback with a 304", async () => {
  for (const [e, tag, status] of [[testEnv, '"old"', 200], [envWithAssets({}, {etag: '"x"'}), '"x"', 503]] as const) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://c1.hearthroom.club/sandbox/", {headers: {"If-None-Match": tag}}), e, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(status);
  }
});
for (const root of ['sukisuki.ai', 'sukisuki.chat', 'sukisuki.pro']) {
  it(`serves isolated sandbox assets and denies app routes on ${root}`, async () => {
    expect(isSelfHost(root)).toBe(true);
    expect(isSandboxHost(`c1.${root}`)).toBe(true);
    expect(sandboxRoleIdOf(`c1.${root}`)).toBe('1');
    const page = await get(`https://c1.${root}/sandbox/`);
    expect(page.status).toBe(200);
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toContain(`https://${root}`);
    expect(csp).toContain(`https://play.${root}`);
    expect(csp).not.toContain('https://*');
    expect(csp).not.toMatch(/(?:^|; )sandbox /);
    expect(isSandboxHost(`c2.${root}`)).toBe(true);
    expect(new URL(`https://c1.${root}`).origin).not.toBe(new URL(`https://c2.${root}`).origin);
    expect((await get(`https://c1.${root}/v1/cards`)).status).toBe(404);
    expect(isSandboxHost(`c1.${root}.evil.test`)).toBe(false);
  });
}
