import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { proxyApi } from "../src/api-proxy";
import type { Env } from "../src/types";
import { upstream } from "../src/upstream";

const SERVE = "/open/v1/role/author-asset/serve?roleId=synthetic";
const OPENING = "/open/v1/role/author-asset/opening?roleId=synthetic";
const KEY = "X-Arkolink-Card-Asset-Key", READER = "X-Arkolink-Card-Asset-Reader";
const bindings = { ...env, ARKOLINK_API_BASE: "https://api.arkolink.test", ARKOLINK_EDGE_SECRET: "synthetic-edge", ARKOLINK_CARD_ASSET_KEY: "synthetic-asset-key" } as Env;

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
  const forged = { [KEY]: "forged", [READER]: "server" };
  const asset = await read(SERVE, forged);
  expect(asset.headers.get(KEY)).toBe("synthetic-asset-key");
  expect(asset.headers.get(READER)).toBe("other");
  for (const [path, use] of [["/open/v1/me", bindings], ["/open/v1/role/author-asset?roleId=x", bindings], ["/open/v1/role/author-asset/serve/x", bindings], [SERVE, { ...bindings, ARKOLINK_CARD_ASSET_KEY: undefined }]] as const) {
    const { headers } = await read(path, forged, use as Env);
    expect(headers.has(KEY), path).toBe(false);
    expect(headers.has(READER), path).toBe(false);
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
