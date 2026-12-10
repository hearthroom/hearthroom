/**
 * 卡片封面的同網域來源（縮圖在主網域轉一次，所有網域共用）：
 * 只轉發白名單上的來源與路徑形狀，而且必須是圖；可長期快取。
 */
import { SELF } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.restoreAllMocks());

it("新舊圖片路徑轉發同一來源，帶長期快取", async () => {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    calls.push(String(input));
    return new Response(new Uint8Array([71, 73, 70]), { headers: { "content-type": "image/gif" } });
  });
  const cover = await SELF.fetch("https://c.test/v1/art/media/versions/01a0dc2c-1437-757e-bf0c-1642b26fa778");
  expect(cover.status).toBe(200);
  expect(cover.headers.get("content-type")).toBe("image/gif");
  expect(cover.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  const media = await SELF.fetch("https://c.test/v1/art/media/media/01a0c91e-04d1?raw=1");
  expect(media.status).toBe(200);
  expect((await SELF.fetch("https://c.test/v1/art/arkolink/versions/abc")).status).toBe(200);
  expect((await SELF.fetch("https://c.test/v1/art/objects/hosting/dcbf9395")).status).toBe(200);
  expect((await SELF.fetch("https://c.test/v1/art/previous-media/versions/compat")).status).toBe(200);
  expect((await SELF.fetch("https://c.test/v1/art/previous-objects/hosting/compat")).status).toBe(200);
  expect((await SELF.fetch("https://c.test/v1/art/unknown-source/versions/compat")).status).toBe(404);
  expect(calls).toEqual([
    "https://assets.arkolink.com/versions/01a0dc2c-1437-757e-bf0c-1642b26fa778",
    "https://assets.arkolink.com/media/01a0c91e-04d1?raw=1",
    "https://assets.arkolink.com/versions/abc",
    "https://objects.lunatalk.ai/hosting/dcbf9395",
    "https://assets.arkolink.com/versions/compat",
    "https://objects.lunatalk.ai/hosting/compat",
  ]);
});

it("白名單以外的來源、路徑、或不是圖：404，而且不去外面抓", async () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("<html>", { headers: { "content-type": "text/html" } }));
  for (const path of ["/v1/art/evil/versions/abc", "/v1/art/constructor/versions/abc", "/v1/art/media/secret/abc", "/v1/art/objects/media/abc", "/v1/art/media/secret/abc", "/v1/art/arkolink/secret/abc", "/v1/art/media/versions/../x", "/v1/art/media/versions/a/b"]) {
    expect((await SELF.fetch(`https://c.test${path}`)).status, path).toBe(404);
  }
  expect(fetchSpy).not.toHaveBeenCalled();
  expect((await SELF.fetch("https://c.test/v1/art/media/versions/abc")).status).toBe(404);
});

/** 只有標頭的動態 WebP：畫布 w×h、frames 格（格子內容是空的，這裡只看標頭） */
function animatedWebP(w: number, h: number, frames: number): Uint8Array {
  const chunk = (id: string, payload: number[]) => {
    const n = payload.length;
    return [...id].map((c) => c.charCodeAt(0)).concat([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0], payload, n % 2 ? [0] : []);
  };
  const le24 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255];
  let body = chunk("VP8X", [0x12, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)]).concat(chunk("ANIM", [0, 0, 0, 0, 0, 0]));
  for (let i = 0; i < frames; i++) body = body.concat(chunk("ANMF", [0, 0, 0, 0, 0, 0, ...le24(w - 1), ...le24(h - 1), 50, 0, 0, 0]));
  const size = body.length + 4;
  return new Uint8Array([..."RIFF"].map((c) => c.charCodeAt(0)).concat([size & 255, (size >> 8) & 255, (size >> 16) & 255, size >>> 24], [..."WEBP"].map((c) => c.charCodeAt(0)), body));
}

// 動圖總面積超過 Cloudflare 轉換上限（5000 萬像素）就轉不了；改向 Harbor 要一份縮小、照樣會動的
it("超過轉換上限的動圖：改給 Harbor 縮好的那份；Harbor 還沒好就先給原圖、短快取", async () => {
  const big = animatedWebP(1024, 1792, 110);
  const calls: string[] = [];
  let previewReady = true;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/preview/")) return previewReady ? new Response(new Uint8Array([9, 9]), { headers: { "content-type": "image/webp" } }) : new Response(null, { status: 503 });
    return new Response(big, { headers: { "content-type": "image/webp" } });
  });
  const res = await SELF.fetch("https://c.test/v1/art/media/versions/01a12f5a-b7d5-7eee-a403-fc80e84bafa6");
  expect(res.status).toBe(200);
  expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([9, 9]);
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(calls).toEqual(["https://assets.arkolink.com/versions/01a12f5a-b7d5-7eee-a403-fc80e84bafa6", "https://api.previous-provider.test/preview/versions/01a12f5a-b7d5-7eee-a403-fc80e84bafa6?v=1"]);

  previewReady = false;
  const fallback = await SELF.fetch("https://c.test/v1/art/media/versions/01a12f5a-b7d5-7eee-a403-fc80e84bafa6");
  expect(fallback.status).toBe(200);
  expect((await fallback.arrayBuffer()).byteLength).toBe(big.byteLength);
  expect(fallback.headers.get("cache-control")).toBe("public, max-age=600");
});

it("沒超過上限的動圖照舊轉發原圖，不去要縮小版", async () => {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    calls.push(String(input));
    return new Response(animatedWebP(360, 640, 80), { headers: { "content-type": "image/webp" } });
  });
  const res = await SELF.fetch("https://c.test/v1/art/media/versions/01a0dc2c-1437-757e-bf0c-1642b26fa778");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(calls).toHaveLength(1);
});

const roleId = "01a0dc2c-1437-757e-bf0c-1642b26fa778";
const mediaId = "01a0c91e-04d1-778e-a222-1642b26fa779";
it("card-media 的封面、背景與分享圖使用同一條嚴格圖檔代理", async () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array([71, 73, 70]), { headers: { "content-type": "image/gif" } }));
  const res = await SELF.fetch(`https://c.test/v1/art/media/card-media/${roleId}/${mediaId}`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/gif");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(fetchSpy).toHaveBeenCalledWith(`https://assets.arkolink.com/card-media/${roleId}/${mediaId}`, expect.anything());
});
it("card-media 不放行缺少 UUID、額外路徑、編碼分隔符或任意來源", async () => {
  const spy = vi.spyOn(globalThis, "fetch");
  for (const path of [
    `card-media/${roleId}`, `card-media/${roleId}/abc`, `card-media/abc/${mediaId}`,
    `card-media/${roleId}/${mediaId}/extra`, `card-media/${roleId}/${mediaId}.png`,
    `card-media/${roleId}%2f${mediaId}`, `card-media/${roleId}/${mediaId}%2fextra`,
    `card-media/https:/${mediaId}`, `card-media/${roleId}/${mediaId}/`,
  ]) expect((await SELF.fetch(`https://c.test/v1/art/media/${path}`)).status, path).toBe(404);
  expect(spy).not.toHaveBeenCalled();
});
it("card-media 的非圖片與不存在圖片仍回 404", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>", { headers: { "content-type": "text/html" } }));
  expect((await SELF.fetch(`https://c.test/v1/art/media/card-media/${roleId}/${mediaId}`)).status).toBe(404);
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockResolvedValue(new Response(null, { status: 404 }));
  expect((await SELF.fetch(`https://c.test/v1/art/media/card-media/${roleId}/${mediaId}`)).status).toBe(404);
});
