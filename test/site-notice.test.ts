import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { resetMaintenanceMemo } from "../src/maintenance";
import { siteNoticeResponse } from "../src/site-notice";
import { resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  resetMaintenanceMemo();
  const cache = await caches.open("hearthroom-site-notice-v1");
  for (const key of ["snapshot", "retry"]) {
    await cache.delete(`https://sukisuki.ai/.well-known/hearthroom-cache/site-notice/${key}`);
  }
});

const endpoint = "https://sukisuki.ai/v1/site-notice";
const configuration = (now: number) => ({
  id: "maintenance-dec",
  startsAt: now - 500,
  endsAt: now + 60_000,
  messages: { "zh-Hant": "維護預告", en: "Scheduled maintenance" },
  link: "/blog/maintenance",
});
const store = (value: unknown, key = "site_notice") => env.DB
  .prepare("INSERT OR REPLACE INTO community_settings (key,value,updated_at) VALUES (?,?,1)")
  .bind(key, JSON.stringify(value)).run();

it("serves only the active notice to guests on site and play hosts", async () => {
  const now = Date.now();
  vi.useFakeTimers({ now, toFake: ["Date"] });
  try {
    const absent = await SELF.fetch(endpoint);
    expect(absent.status).toBe(200);
    expect(await absent.json()).toEqual({ notice: null });
    vi.setSystemTime(now + 60_000);
    const notice = { ...configuration(Date.now()), startsAt: Date.now() + 1000 };
    await store({ ...notice, internal: "not public" });
    expect(await (await SELF.fetch(endpoint)).json()).toEqual({ notice: null });
    vi.setSystemTime(notice.startsAt);
    for (const host of ["sukisuki.ai", "sukisuki.chat", "play.sukisuki.ai"]) {
      const response = await SELF.fetch(`https://${host}/v1/site-notice`);
      expect(response.status, host).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json(), host).toEqual({ notice });
    }
    expect((await SELF.fetch("https://c123.hearthroom.club/v1/site-notice")).status).toBe(404);
    vi.setSystemTime(notice.endsAt);
    expect(await (await SELF.fetch(endpoint)).json()).toEqual({ notice: null });
  } finally {
    vi.useRealTimers();
  }
});

it("omits a malformed link and reports invalid stored configuration without affecting the site", async () => {
  const now = Date.now();
  const notice = { ...configuration(now), endsAt: now + 90_000, link: null };
  vi.useFakeTimers({ now, toFake: ["Date"] });
  try {
    await store({ ...notice, link: "/\\outside.example" });
    const response = await SELF.fetch(endpoint);
    expect(await response.json()).toEqual({ notice });
    await store({ ...notice, messages: { en: "研".repeat(201) } });
    vi.setSystemTime(now + 60_000);
    const ctx = createExecutionContext();
    const bad = await worker.fetch(new Request(endpoint), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(bad.status).toBe(200);
    expect(await bad.json()).toEqual({ notice });
    const metrics = await SELF.fetch("https://sukisuki.ai/metrics");
    expect(await metrics.text()).toContain('hearthroom_site_notice_requests_total{operation="refresh",outcome="invalid_config"} 1\n');
    expect((await SELF.fetch("https://sukisuki.ai/v1/health")).status).toBe(200);
  } finally {
    vi.useRealTimers();
  }
});

it("reuses a successful snapshot for 60 seconds across site and play hosts and refreshes after it expires", async () => {
  const now = Date.now();
  const notice = { ...configuration(now), endsAt: now + 120_000 };
  vi.useFakeTimers({ now, toFake: ["Date"] });
  try {
    await store(notice);
    const response = await SELF.fetch(endpoint);
    expect(await response.json()).toEqual({ notice });
    await env.DB.prepare("DELETE FROM community_settings WHERE key='site_notice'").run();
    vi.setSystemTime(now + 59_999);
    expect(await (await SELF.fetch("https://play.sukisuki.ai/v1/site-notice?poll=1")).json()).toEqual({ notice });
    vi.setSystemTime(now + 60_000);
    expect(await (await SELF.fetch(endpoint)).json()).toEqual({ notice: null });
  } finally {
    vi.useRealTimers();
  }
});

it("returns stale or empty data during D1 errors, limits retries, and recovers", async () => {
  const now = Date.now();
  const notice = { ...configuration(now), endsAt: now + 80_000 };
  const first = vi.fn<() => Promise<string | null>>();
  const prepare = vi.fn(() => ({ bind: () => ({ first }) }));
  const withSession = vi.fn(() => ({ prepare }));
  const binding = { withSession } as unknown as D1Database;
  const get = async () => {
    const ctx = createExecutionContext();
    const response = await siteNoticeResponse(binding, env.DB, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return response.json();
  };
  vi.useFakeTimers({ now, toFake: ["Date"] });
  try {
    first.mockRejectedValue(new Error("D1 request failed", {
      cause: new Error("D1_ERROR: database admission failed (7429)"),
    }));
    expect(await get()).toEqual({ notice: null });
    expect(await get()).toEqual({ notice: null });
    expect(first).toHaveBeenCalledTimes(1);

    first.mockResolvedValueOnce(JSON.stringify(notice));
    vi.setSystemTime(now + 15_000);
    expect(await get()).toEqual({ notice });
    vi.setSystemTime(now + 75_000);
    expect(await get()).toEqual({ notice });
    vi.setSystemTime(notice.endsAt);
    expect(await get()).toEqual({ notice: null });
    expect(first).toHaveBeenCalledTimes(3);

    first.mockResolvedValueOnce(null);
    vi.setSystemTime(now + 90_000);
    expect(await get()).toEqual({ notice: null });
    expect(await get()).toEqual({ notice: null });
    expect(first).toHaveBeenCalledTimes(4);
    expect(withSession.mock.calls).toEqual(Array.from({ length: 4 }, () => ["first-primary"]));

    const metrics = await SELF.fetch("https://sukisuki.ai/metrics");
    const body = await metrics.text();
    expect(body).toContain('hearthroom_site_notice_requests_total{operation="refresh",outcome="d1_overloaded"} 2\n');
    expect(body).toContain('hearthroom_site_notice_requests_total{operation="refresh",outcome="ok"} 2\n');
    expect(body).toContain('hearthroom_site_notice_requests_total{operation="status",outcome="stale"} 1\n');
    expect(body).toContain('hearthroom_site_notice_requests_total{operation="status",outcome="empty"} 3\n');
  } finally {
    vi.useRealTimers();
  }
});

it("lets maintenance take over the notice endpoint", async () => {
  await store(configuration(Date.now()));
  await store({ enabled: true }, "site_maintenance");
  const response = await SELF.fetch(endpoint);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: "site_maintenance" });
});

it("records only the notice ID and bounded action as notice-specific AE data", async () => {
  const writeDataPoint = vi.fn();
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request("https://sukisuki.ai/v1/e", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([
      ...["shown", "dismissed", "clicked", "other"].map(detail => ({
        event: "site_notice", subject: "maintenance-dec", detail,
        route: "/private", locale: "en", from: "play",
      })),
      {event: "site_notice", detail: "shown", subject: "user@example.com"},
    ]),
  }), { ...env, EVENTS: { writeDataPoint } }, ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(204);
  const events = writeDataPoint.mock.calls.map(([point]) => point.blobs)
    .filter(blobs => blobs[0] === "site_notice");
  expect(events.map(blobs => [blobs[10], blobs[13]])).toEqual(
    ["shown", "dismissed", "clicked"].map(detail => ["maintenance-dec", detail]),
  );
  expect(events.every(blobs => blobs.slice(1, 10).every((value: string) => !value))).toBe(true);
});
