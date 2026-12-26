import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";
// Synthetic cross-language fixture agreed with Provider.
const vector = {
  key: "test-only-relay-v1",
  canonical: "fixture/game/" + "a".repeat(40) + "/%E6%B8%AF%E5%8F%A3/%E5%9C%96%20100%25.webp?h=" + "b".repeat(64) + "&n=42",
  signature: "uARZjCzZoYvklNSPPViyzPaWS4EethukF6mDZnlPJt4",
};

const encoder = new TextEncoder();
const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(value => value.toString(16).padStart(2, "0")).join("");
const sandbox = "https://cfixture.sukisuki.ai";
const body = 'export const name = "fixture";';
const upstream = "https://raw.githubusercontent.com/";
const event = vi.fn();
let sequence = 0;

async function asset(path = "fixture.mjs", content = body, expectedHash?: string, declaredSize?: number) {
  const commit = (++sequence).toString(16).padStart(40, "0");
  const hash = expectedHash ?? hex(await crypto.subtle.digest("SHA-256", encoder.encode(content)));
  const bytes = declaredSize ?? encoder.encode(content).byteLength;
  const canonical = "fixture/game/" + commit + "/" + path + "?h=" + hash + "&n=" + bytes;
  const key = await crypto.subtle.importKey("raw", encoder.encode(vector.key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(canonical)))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return { url: sandbox + "/gh/" + canonical + "&s=" + signature, commit, hash, path };
}

function request(url: string, dest?: string, country?: string, etag?: string) {
  const headers = new Headers();
  if (dest !== undefined) headers.set("Sec-Fetch-Dest", dest);
  if (etag !== undefined) headers.set("If-None-Match", etag);
  return new Request(url, { headers, cf: country ? { country } : {} });
}

async function open(req: Request) {
  const settings = { ...env, GAME_RELAY_SECRET: vector.key, EVENTS: { writeDataPoint: event } } as Env;
  const ctx = createExecutionContext();
  const response = await worker.fetch(req, settings, ctx);
  return { response, ctx };
}

async function get(req: Request) {
  const { response, ctx } = await open(req);
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
}

afterEach(() => {
  vi.restoreAllMocks();
  event.mockClear();
});

describe("registered GitHub assets", () => {
  it("rejects incomplete URLs and unregistered files before any public fetch", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    const one = await asset();
    for (const url of [sandbox + "/gh/fixture/game/not-a-commit/a.js", one.url.split("&s=")[0]!]) {
      const response = await get(request(url));
      expect(response.status).toBe(400);
      expect(response.json().error.code).toBe("bad_request");
    }
    const response = await get(request(one.url.replace(one.hash, "e".repeat(64)), "image", "TW"));
    expect(response.status).toBe(403);
    expect(response.headers.get("X-HR-Relay-Error")).toBe("not_registered");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts the pinned Unicode vector and redirects only image and audio destinations with known permitted geography", async () => {
    const url = sandbox + "/gh/" + vector.canonical + "&s=" + vector.signature;
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
    for (const dest of ["image", "audio"]) {
      const redirected = await get(request(url, dest, "TW"));
      expect(redirected.status).toBe(302);
      expect(redirected.headers.get("Vary")).toBe("Sec-Fetch-Dest");
      expect(redirected.headers.get("Cache-Control")).toBe("no-store");
      expect(redirected.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(redirected.headers.get("Location")).toBe(upstream + vector.canonical.split("?")[0]);
    }
    expect(fetch).not.toHaveBeenCalled();
    const cases = [["image", "CN", ""], ["image", undefined, ""], [undefined, "TW", ""], ["worker", "TW", ""],
      ["empty", "TW", ""], ["image", "TW", "&relay=1"]] as const;
    for (const [dest, region, suffix] of cases) {
      expect((await get(request(url + suffix, dest, region))).json().error.code).toBe("source_missing");
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("blocks registered repositories before returning a redirect or a cached asset", async () => {
    const one = await asset();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));
    expect((await get(request(one.url))).status).toBe(200);
    await env.DB.prepare("INSERT INTO game_relay_blocks(owner,repo,commit_sha,reason,created_at) VALUES('fixture','game',?, 'fixture', 0)")
      .bind(one.commit).run();
    const cache = await caches.open("hr-game-relay-v1");
    await cache.delete("https://sukisuki.ai/.game-relay-cache/blocked/fixture/game/" + one.commit);
    for (const dest of ["empty", "image"]) {
      const response = await get(request(one.url, dest, "TW"));
      expect(response.status).toBe(451);
      expect(response.json().error.code).toBe("blocked");
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("serves verified bytes with safe headers, shares cached bytes across sandboxes, and supports conditional requests", async () => {
    const one = await asset();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { headers: { "X-Untrusted": "ignored" } }));
    const first = await get(request(one.url, "worker"));
    expect(first.status).toBe(200);
    expect(first.text).toBe(body);
    expect(first.headers.get("Content-Type")).toBe("text/javascript");
    expect(first.headers.get("Content-Security-Policy")).toContain("connect-src 'self'");
    expect(first.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(first.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(first.headers.get("Cache-Control")).toContain("max-age=3600");
    expect(first.headers.get("X-Untrusted")).toBeNull();
    expect((await get(request(one.url.replace("cfixture.", "canother.")))).text).toBe(body);
    expect((await get(request(one.url, "script", "TW", 'W/"' + one.hash + '"'))).status).toBe(304);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(event.mock.calls.map(([point]) => point.blobs)).toEqual(expect.arrayContaining([
      expect.arrayContaining(["game_relay", "miss_ok"]),
      expect.arrayContaining(["game_relay", "hit"]),
    ]));
    expect(JSON.stringify(event.mock.calls)).not.toContain("fixture/game");
  });

  it("rejects a signed unsupported type without fetch", async () => {
    const one = await asset("sample.html");
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    const response = await get(request(one.url, "image", "TW"));
    expect(response.status).toBe(415);
    expect(response.json().error.code).toBe("type_not_allowed");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("negatively caches a short-file hash mismatch without confusing a valid hash", async () => {
    const content = "abc";
    const one = await asset("sample.json", content, "a".repeat(64));
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(content));
    for (let i = 0; i < 2; i++) {
      const response = await get(request(one.url));
      expect(response.status).toBe(409);
      expect(response.json().error.code).toBe("hash_mismatch");
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [404, {}, 404, "source_missing", true],
    [429, { "Retry-After": "30" }, 503, "source_rate_limited", true],
    [403, { "X-RateLimit-Remaining": "0" }, 503, "source_rate_limited", true],
    [200, { "Content-Length": String(100 * 1024 * 1024 + 1) }, 413, "too_large", false],
    [502, {}, 502, "source_unavailable", false],
    [302, { Location: "https://www.example.com" }, 502, "source_unavailable", false],
  ] as const)("maps upstream %i and applies the corresponding retry/cache policy", async (status, headers, expected, code, cached) => {
    const one = await asset();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status, headers: headers as HeadersInit }));
    for (let i = 0; i < 2; i++) {
      const result = await get(request(one.url));
      expect(result.status).toBe(expected);
      expect(result.json().error.code).toBe(code);
      expect(result.headers.get("Retry-After") !== null).toBe(code === "source_rate_limited");
    }
    expect(fetch).toHaveBeenCalledTimes(cached ? 1 : 2);
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });
  it("maps a rejected upstream timeout without caching it", async () => {
    const assetUrl = await asset();
    const mocked = vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("Fixture timeout", "TimeoutError"));
    for (let i = 0; i < 2; i++) expect((await get(request(assetUrl.url))).json().error.code).toBe("source_unavailable");
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it("streams a large, incorrect body until the fixed-length response fails and remembers 409", async () => {
    const size = 9 * 1024 * 1024;
    const assetUrl = await asset("large.wasm", "", "f".repeat(64), size);
    const mocked = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      let remaining = size;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (remaining === 0) return controller.close();
          const chunk = new Uint8Array(Math.min(remaining, 256 * 1024));
          remaining -= chunk.byteLength;
          controller.enqueue(chunk);
        },
      }));
    });
    const { response, ctx } = await open(request(assetUrl.url));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe(String(size));
    await expect(response.arrayBuffer()).rejects.toThrow();
    await waitOnExecutionContext(ctx);
    const retry = await get(request(assetUrl.url));
    expect(retry.status).toBe(409);
    expect(mocked).toHaveBeenCalledTimes(1);
  });

  it("serves verified Godot .pck packs as application/octet-stream without redirecting", async () => {
    const pckBody = "GDPC\x02\x00\x00\x00\x04\x00\x00\x00\x03\x00\x00\x00\x00\x00\x00\x00";
    const one = await asset("assets/game.pck", pckBody);
    const mocked = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(pckBody));
    const response = await get(request(one.url, "empty", "TW"));
    expect(response.status).toBe(200);
    expect(response.text).toBe(pckBody);
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Security-Policy")).toBeNull();
    expect(mocked).toHaveBeenCalledTimes(1);
  });

});

it('keeps signed mainland image and audio requests on the relay and ignores forged geography', async () => {
  const { signed, bindings, visitor, source, secret } = await import('./edge-fixture');
  const host = 'cfixture.qimengchat1.com';
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(body));
  for (const dest of ['image','audio']) {
    const one = await asset(dest === 'image' ? 'cover.png' : 'sound.mp3');
    for (const [peer, country] of [[visitor, 'CN'], [source, 'CN'], [source, 'XX']]) {
      const ctx = createExecutionContext();
      const req = new Request(one.url.replace(sandbox, 'https://' + host), {
        cf: { country: 'US' },
        headers: { 'Sec-Fetch-Dest': dest, ...await signed(peer, secret, visitor, country, host) },
      });
      const res = await worker.fetch(req, { ...env, ...bindings, GAME_RELAY_SECRET: vector.key }, ctx);
      expect(res.status).toBe(peer === source ? 200 : 302);
      await res.arrayBuffer();
      await waitOnExecutionContext(ctx);
    }
  }
  expect(fetch).toHaveBeenCalledTimes(2);
});

function unityData(nameLength = 1) {
  const end = 32 + nameLength;
  const data = new Uint8Array(end + 4);
  data.set(encoder.encode("UnityWebData1.0"));
  const view = new DataView(data.buffer);
  for (const [i, n] of [end, end, 4, nameLength].entries()) view.setUint32(16 + i * 4, n, true);
  data.fill(97, 32, end);
  data.set([65, 66, 67, 68], end);
  return data;
}

describe("Unity Web data relay", () => {
  it("validates the entire directory before serving cold and warm byte ranges", async () => {
    const data = unityData(5000);
    const one = await asset("build/g.DATA", "", hex(await crypto.subtle.digest("SHA-256", data)), data.length);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(data));
    for (const range of ["bytes=5033-", "bytes=-3"]) {
      const req = request(one.url, "image", "TW");
      req.headers.set("Range", range);
      const result = await get(req);
      expect(result.status).toBe(206);
      expect(result.headers.get("Content-Range")).toBe("bytes 5033-5035/5036");
      expect(result.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(result.text).toBe("BCD");
    }
    expect((await get(request(one.url))).text.endsWith("ABCD")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects bad directories even with matching hashes, a Range or If-None-Match", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    for (const [at, n] of [[0, 0], [15, 1], [16, 20], [16, 32], [16, 34], [20, 32], [24, 5], [28, 2]]) {
      const data = unityData();
      data[at!] = n!;
      const one = await asset("game.data", "", hex(await crypto.subtle.digest("SHA-256", data)), data.length);
      fetch.mockImplementation(async () => new Response(data));
      for (const tag of ["*", undefined]) {
        const req = request(one.url, "empty", "CN", tag);
        req.headers.set("Range", "bytes=34-");
        const result = await get(req);
        expect(result.status).toBe(415);
        expect(result.headers.get("Cache-Control")).toBe("no-store");
      }
    }
    expect(fetch).toHaveBeenCalledTimes(16);
  });
});

function largeUnity(size: number, invalid = false) {
  // A second directory entry straddles a 256 KiB block boundary.
  const end = 262150 + 12;
  const prefix = unityData(262138 - 32);
  const view = new DataView(prefix.buffer);
  view.setUint32(16, end, true);
  view.setUint32(20, end, true);
  view.setUint32(262138, end, true);
  let position = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (position === size) return controller.close();
      const chunk = new Uint8Array(Math.min(size - position, 65536));
      if (position < prefix.length) chunk.set(prefix.subarray(position, position + chunk.length));
      if (position === 262144) new DataView(chunk.buffer).setUint32(2, invalid ? 13 : 12, true);
      position += chunk.length;
      controller.enqueue(chunk);
    },
  });
}

it.each([8 * 1024 * 1024 + 1, 100 * 1024 * 1024])("preflights and streams %i bytes with bounded buffers", async size => {
  const hash = new crypto.DigestStream("SHA-256");
  await largeUnity(size).pipeTo(hash);
  const one = await asset("build/game.data", "", hex(await hash.digest), size);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(largeUnity(size)));
  for (const range of ["bytes=-4", "bytes=0-3"]) {
    const req = request(one.url);
    req.headers.set("Range", range);
    const result = await get(req);
    expect(result.status).toBe(206);
    expect(result.text).toBe(range === "bytes=-4" ? "\0\0\0\0" : "Unit");
  }
  expect(fetch).toHaveBeenCalledTimes(2);
}, 30000);

it("never starts a large download for an invalid late entry, digest or size", async () => {
  const size = 9 * 1024 * 1024;
  const one = await asset("build/game.data", "", "f".repeat(64), size);
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(largeUnity(size, true)))
    .mockResolvedValueOnce(new Response(largeUnity(size)));
  expect((await get(request(one.url))).status).toBe(415);
  expect((await get(request(one.url))).status).toBe(409);
  const huge = await asset("build/game.data", "", one.hash, 100 * 1024 * 1024 + 1);
  expect((await get(request(huge.url))).status).toBe(413);
  expect(fetch).toHaveBeenCalledTimes(2);
});
