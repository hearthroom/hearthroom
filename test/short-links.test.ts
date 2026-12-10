import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { opsMetrics } from "../src/ops-metrics";
import { mintShortCode } from "../src/short-links";
import redirectWorker from "../src/short-link-worker";

const settings = { shareOrigins: ["https://one.test", "https://two.test"], siteOrigin: "https://qimengchat.com" };
const invite = { kind: "invite" as const, memberId: "00000000-0000-4000-8000-000000001115", ref: "ABCD1234", cardId: "", campaignCode: "" };
let config: unknown;
const limit = vi.fn(async (_: { key: string }) => ({ success: true }));
const readConfig = vi.fn(async () => config);

beforeEach(async () => {
  config = settings;
  limit.mockClear();
  readConfig.mockClear();
  await env.DB.prepare("DELETE FROM short_links").run();
  await env.DB.prepare("DELETE FROM ops_metrics WHERE metric='short_link'").run();
  await env.DB.prepare("INSERT OR IGNORE INTO members(id,handle,created_at) VALUES (?, 'jgzjhpxv', 1)").bind(invite.memberId).run();
});

async function request(path: string, method = "GET", origin = "https://one.test") {
  const ctx = createExecutionContext();
  const res = await redirectWorker.fetch(new Request(origin + path, {
    method, headers: { "CF-Connecting-IP": "192.0.2.1" },
  }), { DB: env.DB, CACHE: { get: readConfig } as unknown as KVNamespace, SHORT_LOOKUP_LIMIT: { limit } }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

it("returns one random code under concurrent issuance, with a distinct mapping per target", async () => {
  const codes = await Promise.all(Array.from({ length: 6 }, () => mintShortCode(env.DB, invite)));
  expect(new Set(codes).size).toBe(1);
  expect(codes[0]).toMatch(/^[A-Za-z0-9]{8}$/);
  expect(codes[0]).not.toBe(invite.ref);
  const other = await mintShortCode(env.DB, { ...invite, kind: "card", cardId: "100123" });
  expect(other).not.toBe(codes[0]);
});

it("resolves either configured domain and uses the current configured destination at click time", async () => {
  const code = await mintShortCode(env.DB, invite);
  const first = await request(`/${code}?ref=spoofed`);
  expect(first.status).toBe(302);
  expect(first.headers.get("Location")).toBe("https://qimengchat.com/?ref=ABCD1234");
  expect(first.headers.get("Cache-Control")).toBe("no-store");

  config = { ...settings, shareOrigins: ["https://two.test"], siteOrigin: "https://sukisuki.ai" };
  expect((await request(`/${code}`, "GET", "https://two.test")).headers.get("Location"))
    .toBe("https://sukisuki.ai/?ref=ABCD1234");
  expect((await request(`/${code}`)).status).toBe(404);
});

it("lands card shares on the existing card route with their original attribution", async () => {
  const code = await mintShortCode(env.DB, { ...invite, kind: "card", cardId: "100123", campaignCode: "DDCC4321" });
  const res = await request(`/${code}?s=OVERWRITE`);
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("https://qimengchat.com/cards/100123?ref=ABCD1234&s=DDCC4321");
});

it("serves the same plain 404 for invalid requests and reports bounded outcomes on the main metrics surface", async () => {
  const code = await mintShortCode(env.DB, invite);
  const samples = [
    ["/", "GET"], ["/robots.txt", "GET"], ["/favicon.ico", "GET"], ["/metrics", "GET"],
    [`/${code}`, "HEAD"], [`/${code}`, "POST"], [`/${code}/`, "GET"], ["/NoSuch00", "GET"],
  ];
  for (const [path, method] of samples) {
    const res = await request(path, method);
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("Location")).toBeNull();
    expect(await res.text()).toBe(method === "HEAD" ? "" : "Not Found");
  }
  expect(readConfig).toHaveBeenCalledTimes(1);
  expect(limit).toHaveBeenCalledTimes(1);
  limit.mockResolvedValueOnce({ success: false });
  expect((await request(`/${code}`)).status).toBe(404);
  expect(readConfig).toHaveBeenCalledTimes(1);
  expect((await request(`/${code}`)).status).toBe(302);
  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_short_link_requests_total{operation="resolve",outcome="not_found"} 8');
  expect(metrics).toContain('hearthroom_short_link_requests_total{operation="resolve",outcome="limited"} 1');
  expect(metrics).toContain('hearthroom_short_link_requests_total{operation="resolve",outcome="hit"} 1');
  expect(metrics).not.toContain(code);
});

it("cannot redirect outside the configured site family or resolve without a destination", async () => {
  const code = await mintShortCode(env.DB, invite);
  for (const siteOrigin of ["", ["https://qimengchat.com"], "https://sukisuki.ai@other.test", "https://sukisuki.ai/path", "https://other.test"]) {
    config = { ...settings, siteOrigin };
    expect((await request(`/${code}`)).status).toBe(404);
  }
});
