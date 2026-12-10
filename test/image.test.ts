import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowedImageUrl } from "../src/shortcut";
import { imageReference } from "../src/card-media";
import worker, { imageCache } from "../src/index";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function get(path: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://c.test${path}`), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

let gen = 0;
beforeEach(() => { imageCache.namespace = `image-test-${++gen}`; });
afterEach(() => vi.unstubAllGlobals());

describe("圖片代抓（匯出 PNG 卡用）", () => {
  it.each([
    "assets.harperharbor.com", "assets.arkolink.com",
    "assets.lunatalk.ai", "objects.lunatalk.ai", "cdn.lunatalk.ai",
  ])("產品網域 %s：可匯出且保留 PNG 位元組", async (host) => {
    const fetchSpy = vi.fn(async () => new Response(PNG, { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetchSpy);
    const url = `https://${host}/u/test/avatar.png`;
    const res = await get("/v1/image?u=" + encodeURIComponent(url));
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(fetchSpy).toHaveBeenCalledWith(url, expect.any(Object));
    const unrelated = `https://${host}.evil.example/u/test/avatar.png`;
    expect((await get("/v1/image?u=" + encodeURIComponent(unrelated))).status).toBe(403);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(["assets.harperharbor.com", "assets.arkolink.com", "assets.lunatalk.ai", "objects.lunatalk.ai", "cdn.lunatalk.ai"])("卡片保留既有 %s 圖片參照與安裝圖示", (host) => {
    const url = `https://${host}/existing/portrait.png`;
    expect(imageReference(env, "arkolink", url)).toBe(url);
    expect(allowedImageUrl(url)?.href).toBe(url);
    expect(allowedImageUrl(`https://${host}.evil.example/image.png`)).toBeNull();
    expect(() => imageReference(env, "arkolink", `https://${host}.evil.example/image.png`)).toThrow();
  });

  it("放行的主機：原樣轉回位元組與 content-type，帶快取頭", async () => {
    const fetchSpy = vi.fn(async () => new Response(PNG, { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetchSpy);
    const res = await get("/v1/image?u=" + encodeURIComponent("https://assets.harperharbor.com/asset/a.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("不在名單上的主機、非 https、壞網址一律拒絕，而且不去抓", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect((await get("/v1/image?u=" + encodeURIComponent("https://evil.example/x.png"))).status).toBe(403);
    expect((await get("/v1/image?u=" + encodeURIComponent("http://objects.harbor.ai/x.png"))).status).toBe(403);
    expect((await get("/v1/image?u=not-a-url")).status).toBe(400);
    expect((await get("/v1/image?u=" + encodeURIComponent("https://assets.arkolink.com.evil.example/a.png"))).status).toBe(403);
    expect((await get("/v1/image?u=" + encodeURIComponent("http://assets.harbor.ai/a.png"))).status).toBe(403);
    for (const host of ["arkolink.com", "new.cdn.arkolink.com", "lunatalk.ai", "images.lunatalk.ai", "arkolink.com.evil.example"]) {
      expect((await get("/v1/image?u=" + encodeURIComponent(`https://${host}/a.png`))).status).toBe(403);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([404, 410])("上游說這張圖不存在（%i）：回 404，不包成 502", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("gone", { status })));
    expect((await get("/v1/image?u=" + encodeURIComponent("https://assets.arkolink.com/missing.png"))).status).toBe(404);
  });

  it.each([403, 500, 503])("上游自己出問題（%i）：仍回 502", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status })));
    expect((await get("/v1/image?u=" + encodeURIComponent("https://assets.arkolink.com/a.png"))).status).toBe(502);
  });

  it("上游回的不是圖就不轉：這條路不能變成任意內容的代理", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { headers: { "content-type": "text/html" } })));
    expect((await get("/v1/image?u=" + encodeURIComponent("https://assets.arkolink.com/x"))).status).toBe(502);
  });
});
