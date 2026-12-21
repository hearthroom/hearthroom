import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import worker from "../src/index";
import { upsertCard } from "../src/cards";
import { resetDb, restoreUpstream, role, rolesOnProviders } from "./helpers";

// 爬蟲與可用性監測常用 HEAD 探頁：每種頁面都要回跟 GET 一樣的狀態，只是不帶內容。
// 用建好的 web/dist（真的資源層）：它對 HEAD 回的是沒有內容、標頭不可改的回應，假資源層重現不了。
const testEnv = env;
async function fetchPage(method: "GET" | "HEAD", path: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://sukisuki.ai${path}`, { method, headers: { Accept: "text/html" } }), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: await res.text(), type: res.headers.get("content-type") };
}

beforeEach(async () => {
  await resetDb();
  rolesOnProviders({});
  await upsertCard(env.DB, role({ roleId: "r-1", name: "夜行偵探", authorNumId: 7, authorName: "月光" }), Date.now());
});
afterEach(restoreUpstream);

for (const path of ["/zh-Hans/login", "/zh-Hans/library", "/en/me", "/discover", "/", "/cards/r-1", "/guide", "/updates", "/zh-Hans/about", "/manifest.webmanifest"]) {
  it(`HEAD ${path} answers like GET without a body`, async () => {
    const get = await fetchPage("GET", path);
    const head = await fetchPage("HEAD", path);
    expect(head.status).toBe(get.status);
    expect(head.status).toBeLessThan(500);
    expect(head.type).toBe(get.type);
    expect(head.body).toBe("");
  });
}
