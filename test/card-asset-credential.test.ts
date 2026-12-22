import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { proxyApi } from "../src/api-proxy";
import type { Env } from "../src/types";
import { upstream } from "../src/upstream";

const SERVE = "/open/v1/role/author-asset/serve?roleId=synthetic";
const OPENING = "/open/v1/role/author-asset/opening?roleId=synthetic";
const KEY = "X-Arkolink-Card-Asset-Key", READER = "X-Arkolink-Card-Asset-Reader", SITE = "X-Arkolink-Card-Asset-Site";
const bindings = { ...env, ARKOLINK_API_BASE: "https://api.arkolink.com", ARKOLINK_OPEN_API_PERCENT: "100", ARKOLINK_EDGE_SECRET: "synthetic-edge", ARKOLINK_CARD_ASSET_KEY: "synthetic-asset-key" } as Env;

let sent: Request[] = [];
beforeEach(() => {
  sent = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    sent.push(new Request(input as RequestInfo, init));
    return Response.json({ rules: [] }, { headers: { ETag: '"v1"', "Cache-Control": "private, no-cache" } });
  });
});
afterEach(() => vi.restoreAllMocks());

const read = async (path: string, headers: Record<string, string> = {}, use: Env = bindings, host = "sukisuki.ai") => {
  const res = await proxyApi(new Request(`https://${host}/arkolink-api${path}`, { headers: { "CF-Connecting-IP": "203.0.113.7", ...headers } }), use);
  return { res, headers: sent.at(-1)!.headers };
};

it("reads card display assets with the site's credential on every site host", async () => {
  for (const host of ["sukisuki.ai", "www.sukisuki.ai", "play.sukisuki.ai", "hearthroom.club", "sukisuki.chat", "sukisuki.pro", "qimengchat.com", "qimengchat1.com"])
    for (const path of [SERVE, OPENING]) {
      const { res, headers } = await read(path, { "Sec-Fetch-Site": "same-origin", Authorization: "Bearer synthetic", "If-None-Match": '"v0"' }, bindings, host);
      expect(headers.get(KEY), host).toBe("synthetic-asset-key");
      expect(headers.get(READER)).toBe("browser");
      expect(headers.get(SITE)).toBe(host.replace(/^(www|play)\./, ""));
      expect(headers.get("Authorization")).toBe("Bearer synthetic");
      expect(headers.get("If-None-Match")).toBe('"v0"');
      // 憑證不會出現在給瀏覽器的回應裡。
      expect(JSON.stringify([...res.headers])).not.toContain("synthetic-asset-key");
    }
  expect((await read(SERVE)).res.headers.get("Cache-Control")).toBe("private, no-cache");
});

it("counts reads that did not come from a page on the site separately", async () => {
  for (const site of ["", "cross-site"]) expect((await read(SERVE, { "Sec-Fetch-Site": site })).headers.get(READER)).toBe("other");
});

it("callers cannot supply the credential, and nothing else carries it", async () => {
  const forged = { [KEY]: "forged", [READER]: "server", [SITE]: "forged.example" };
  const asset = await read(SERVE, forged);
  expect(asset.headers.get(KEY)).toBe("synthetic-asset-key");
  expect(asset.headers.get(READER)).toBe("other");
  expect(asset.headers.get(SITE)).toBe("sukisuki.ai");
  for (const [path, use] of [["/open/v1/me", bindings], ["/open/v1/role/author-asset?roleId=x", bindings], ["/open/v1/role/author-asset/serve/x", bindings], [SERVE, { ...bindings, ARKOLINK_CARD_ASSET_KEY: undefined }]] as const) {
    const { headers } = await read(path, forged, use as Env);
    expect(headers.has(KEY), path).toBe(false);
    expect(headers.has(READER), path).toBe(false);
    expect(headers.has(SITE), path).toBe(false);
  }
});

it("an encoded spelling of the same endpoint carries it as well", async () => {
  // 上游會解碼路徑再選端點；漏帶的話，上游會以為本站沒帶憑證。
  expect((await read("/open/v1/role/author%2Dasset/serve?roleId=x")).headers.get(KEY)).toBe("synthetic-asset-key");
  expect((await read("/open/v1/role/author%2Dasset?roleId=x")).headers.has(KEY)).toBe(false);
});

it("sends the credential only to the current upstream", async () => {
  const previous = { ...bindings, PREVIOUS_PROVIDER_API_ORIGIN: "https://api.previous-provider.test", ARKOLINK_OPEN_API_PERCENT: "0" } as unknown as Env;
  expect((await read(SERVE, {}, previous)).headers.has(KEY)).toBe(false);
  expect(new URL(sent.at(-1)!.url).origin).toBe("https://api.previous-provider.test");
  await upstream.fetchSharedState({ ...bindings, ARKOLINK_API_BASE: "https://api.self-hosted.test" } as Env, "synthetic-role");
  expect(sent.at(-1)!.headers.has(KEY)).toBe(false);
  expect(sent.at(-1)!.headers.has("X-Arkolink-Edge-Secret")).toBe(false);
});

it("passes redirects, revalidation and streamed openings through unchanged, without echoing the credential", async () => {
  const cases = [
    new Response(null, { status: 302, headers: { Location: "https://assets.arkolink.com/opening/x.html" } }),
    new Response(null, { status: 304, headers: { ETag: '"v1"', "Cache-Control": "private, no-cache" } }),
    new Response("<main>opening</main>", { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "sandbox", [KEY]: "synthetic-asset-key", [READER]: "browser" } }),
  ];
  for (const from of cases) {
    const answers = [from.clone(), from.clone()];
    vi.mocked(globalThis.fetch).mockImplementation(async () => answers.shift()!);
    const on = await proxyApi(new Request(`https://sukisuki.ai/arkolink-api${OPENING}`, { headers: { "CF-Connecting-IP": "203.0.113.7" } }), bindings);
    const off = await proxyApi(new Request(`https://sukisuki.ai/arkolink-api${OPENING}`, { headers: { "CF-Connecting-IP": "203.0.113.7" } }), { ...bindings, ARKOLINK_CARD_ASSET_KEY: undefined } as Env);
    expect(on.status).toBe(from.status);
    expect([...on.headers]).toEqual([...off.headers]);
    expect(await on.text()).toBe(await off.text());
    expect(on.headers.has(KEY)).toBe(false);
    expect(on.headers.has(READER)).toBe(false);
  }
});

it("the review path carries the credential too", async () => {
  const review = await read(`/reviews/01234567-89ab-4def-8123-456789abcdef${SERVE}`);
  expect(review.headers.get(KEY)).toBe("synthetic-asset-key");
  expect(review.headers.get("X-Hearthroom-Review")).toBe("01234567-89ab-4def-8123-456789abcdef");
});

it("the site's own shared-state read says it is the site", async () => {
  await upstream.fetchSharedState(bindings, "synthetic-role");
  expect(sent.at(-1)!.headers.get(KEY)).toBe("synthetic-asset-key");
  expect(sent.at(-1)!.headers.get(READER)).toBe("server");
  // 作者讀自己的草稿時帶他的 token，一樣要憑證。
  await upstream.fetchSharedState(bindings, "synthetic-role", undefined, "synthetic-token");
  expect(sent.at(-1)!.headers.get(KEY)).toBe("synthetic-asset-key");
  expect(sent.at(-1)!.headers.get("Authorization")).toBe("Bearer synthetic-token");
});
