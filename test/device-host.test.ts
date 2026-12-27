/** The device host serves the play page, sign-in and the data the play page needs; everything else is refused. */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveDeviceHost } from "../src/device-host";
import worker from "../src/index";
import { devicePolicy } from "../shared/device-policy";
import { SITE_HOSTS } from "../shared/site-hosts";
import { bearer, microphoneGate, resetDb, restoreUpstream, whoAmI } from "./helpers";

async function open(url: string, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url, { redirect: "manual", ...init, headers: { Accept: "text/html", ...(init.headers as Record<string, string>) } }), env, ctx);
  const body = await res.text();
  await waitOnExecutionContext(ctx);
  return { status: res.status, body, get: (name: string) => res.headers.get(name) };
}
const DEVICE = "https://device.sukisuki.ai";
const refused = (r: Awaited<ReturnType<typeof open>>) => {
  expect(r.status).toBe(404);
  expect(r.get("Content-Security-Policy")).toBe("sandbox");
  expect(r.get("X-Content-Type-Options")).toBe("nosniff");
};

beforeEach(async () => { await resetDb(); whoAmI(null); });
afterEach(restoreUpstream);

describe("device host", () => {
  it("serves its pages with the full policy on every site, whatever the switch says", async () => {
    for (const gate of [null, "on"] as const) {
      if (gate) await microphoneGate(gate);
      for (const root of SITE_HOSTS) for (const path of ["/100021/", "/100021", "/login", "/auth/callback", "/auth/route/issue", "/auth/route/complete"]) {
        const page = await open(`https://device.${root}${path}`);
        expect(page.status, root + path).toBe(200);
        expect(page.get("Content-Security-Policy"), root + path).toBe(devicePolicy(root));
        expect(page.get("Permissions-Policy")).toBe("microphone=(self)");
        expect(page.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
        expect(page.get("Cache-Control")).toBe("private, no-store");
        expect(page.get("X-Content-Type-Options")).toBe("nosniff");
        expect(page.get("ETag")).toBeNull();
      }
    }
  });

  it("does not answer a revalidation with a copy that predates the policy", async () => {
    const page = await open(`${DEVICE}/100021/`, { headers: { "If-None-Match": '"x"', "If-Modified-Since": new Date().toUTCString() } });
    expect(page.status).toBe(200);
  });

  it("keeps the policy when the page itself fails", async () => {
    const assets = { fetch: async () => { throw new Error("down"); } } as unknown as Fetcher;
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${DEVICE}/100021/`, { headers: { Accept: "text/html" } }), { ...env, ASSETS: assets }, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.headers.get("Content-Security-Policy")).toBe(devicePolicy("sukisuki.ai"));
  });

  it("refuses every other page and every odd spelling of an allowed one", async () => {
    for (const path of ["/", "/play/100021", "/en/play/100021", "/cards/100021", "/me", "/review", "/blog", "/sandbox/", "/gh/x", "/go/x", "/internal/x", "/metrics", "/library",
      "/100021/x", "/0/", "/%6cogin", "/login%2f..", "/%61ssets/..%2fv1%2fme", "/%61ssets/..%2fgh/x", "/100021%2f", "/auth%2froute%2fissue", "/LOGIN", "/auth/route/", "/device-bridge"]) refused(await open(DEVICE + path));
  });

  it("does not open pages inside a frame", async () => {
    for (const dest of ["iframe", "frame", "object", "embed"]) refused(await open(`${DEVICE}/100021/`, { headers: { "Sec-Fetch-Dest": dest } }));
  });

  it("answers the play page's data without letting it be opened as a page", async () => {
    const data = await open(`${DEVICE}/v1/me/features`, { headers: bearer() });
    expect(data.status).toBe(200);
    expect(data.get("Content-Security-Policy")).toBe("sandbox");
    expect(data.get("X-Content-Type-Options")).toBe("nosniff");
    for (const dest of ["document", "iframe", "frame", "object", "embed"]) refused(await open(`${DEVICE}/v1/me/features`, { headers: { "Sec-Fetch-Dest": dest } }));
  });

  it("keeps the rest of the site's data off this host", async () => {
    for (const path of ["/v1/review", "/v1/review-ai/x", "/v1/moderation/capabilities", "/v1/blog", "/v1/image?u=x", "/v1/landing/cards", "/v1/me%2ffeatures", "/v1/mefeatures", "/v1/",
      "/arkolink-api/oauth/token", "/arkolink-api/reviews/00000000-0000-4000-8000-000000000001/open/v1/me", "/arkolink-api/open/v2/me", "/arkolink-api"]) refused(await open(DEVICE + path));
  });

  it("never hands out data that a page could run as a script", async () => {
    const answer = (type: string) => serveDeviceHost(new Request(`${DEVICE}/v1/me/features`), async () => new Response("1", { headers: { "Content-Type": type } }));
    for (const type of ["text/javascript", "application/javascript; charset=utf-8", "Application/X-JavaScript", "text/ecmascript"]) expect((await answer(type)).status, type).toBe(404);
    expect((await answer("application/json")).status).toBe(200);
  });

  it("carries the site's API for the play page", async () => {
    const res = await open(`${DEVICE}/arkolink-api/open/v1/me`, { headers: { "CF-Connecting-IP": "203.0.113.7" } });
    expect(res.status).not.toBe(404);
    expect(res.get("Content-Security-Policy")).toBe("sandbox");
  });

  it("only ever answers a file under /assets/ with the file, never with a redirect or a page", async () => {
    const answers: Record<string, () => Response> = {
      "/assets/ok-12345678.js": () => new Response("1", { headers: { "Content-Type": "text/javascript" } }),
      "/assets/same-12345678.js": () => new Response(null, { status: 304 }),
      "/assets/moved.js": () => new Response(null, { status: 307, headers: { Location: "/v1/me/features" } }),
      "/assets/page.js": () => new Response("<html>", { headers: { "Content-Type": "text/html" } }),
      "/assets/broken.js": () => new Response("x", { status: 500 }),
    };
    const assets = { fetch: async (r: Request) => answers[new URL(r.url).pathname]?.() ?? new Response("no", { status: 404 }) } as unknown as Fetcher;
    const get = async (path: string, headers: Record<string, string> = {}) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(DEVICE + path, { redirect: "manual", headers }), { ...env, ASSETS: assets }, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    };
    const ok = await get("/assets/ok-12345678.js");
    expect([ok.status, ok.headers.get("Content-Security-Policy"), ok.headers.get("X-Content-Type-Options")]).toEqual([200, "sandbox", "nosniff"]);
    expect((await get("/assets/same-12345678.js")).status).toBe(304);
    for (const path of ["/assets/moved.js", "/assets/page.js", "/assets/broken.js", "/assets/none.js", "/assets/..%2fv1%2fme", "/assets/x%5c..%5cv1", "/assets/%252e%252e/x"]) expect((await get(path)).status, path).toBe(404);
    expect((await get("/assets/ok-12345678.js", { "Sec-Fetch-Dest": "iframe" })).status).toBe(404);
  });

  it("clears what this host keeps in the browser when its main site signs out, and for nobody else", async () => {
    const forget = (origin?: string, method = "POST") => open(`${DEVICE}/v1/auth/forget`, { method, headers: { "Sec-Fetch-Dest": "empty", ...(origin ? { Origin: origin } : {}) } });
    const done = await forget("https://sukisuki.ai");
    expect(done.status).toBe(204);
    expect(done.get("Clear-Site-Data")).toBe('"storage"');
    for (const other of [undefined, "null", DEVICE, "https://sukisuki.chat", "https://play.sukisuki.ai", "https://evil.test"]) refused(await forget(other));
    refused(await forget("https://sukisuki.ai", "GET"));
    expect((await open("https://sukisuki.ai/v1/auth/forget", { method: "POST", headers: { Origin: "https://sukisuki.ai" } })).get("Clear-Site-Data")).toBeNull();
  });

  it("counts what it refuses", async () => {
    await open(`${DEVICE}/v1/blog`);
    const row = await env.DB.prepare("SELECT * FROM ops_metrics WHERE metric='device_host'").first<Record<string, unknown>>();
    expect(row).toMatchObject({ outcome: "refused" });
  });

  it("leaves the main site, card apps and other names as they were", async () => {
    await microphoneGate("on");
    for (const url of ["https://sukisuki.ai/play/100021", "https://sukisuki.ai/play/100021?mic=1", "https://sukisuki.ai/", "https://play.sukisuki.ai/100021/"]) {
      const page = await open(url);
      expect(page.status, url).toBe(200);
      for (const name of ["Permissions-Policy", "Content-Security-Policy", "Cross-Origin-Opener-Policy"]) expect(page.get(name), url).toBeNull();
      expect(page.get("Set-Cookie") ?? "").not.toContain("hr-mic");
    }
  });
});
