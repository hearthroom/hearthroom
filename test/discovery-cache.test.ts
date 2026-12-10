import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertCard } from "../src/cards";
import worker from "../src/index";
import { recordD1, resetDb, role } from "./helpers";

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

async function fetchDiscovery(path: string, db: D1Database, headers?: HeadersInit) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request("https://discovery.test" + path, { headers }), {
    ...env, DB: db, PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES: "5",
  }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function seedFandoms() {
  const first = await upsertCard(env.DB, role({ roleId: "orbit", tags: ["Space"] }), 10);
  const second = await upsertCard(env.DB, role({ roleId: "garden", tags: ["Garden"] }), 20);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO fandom_entities(qid,labels,aliases,descriptions,search_text,fetched_at) VALUES ('Q1',?,'{}','{}','space orbit',1)")
      .bind(JSON.stringify({ en: "Orbit", ja: "軌道" })),
    env.DB.prepare("UPDATE cards SET fandom='Orbit',fandom_key='wd:Q1',fandom_qid='Q1' WHERE id=?").bind(first.id),
    env.DB.prepare("UPDATE cards SET fandom='Garden',fandom_key='garden' WHERE id=?").bind(second.id),
  ]);
}

async function seedProof(expiresAt: number) {
  await env.DB.prepare(`
    INSERT OR REPLACE INTO public_aggregate_proof(scope,revision,expires_at)
    SELECT 'scheduled-global-v1',revision,? FROM moderation_clock WHERE id=1
  `).bind(expiresAt).run();
}

const tagScans = (queries: string[]) => queries.filter(sql => sql.startsWith("SELECT j.value AS tag, COUNT(*)"));
const fandomScans = (queries: string[]) => queries.filter(sql => sql.startsWith("SELECT c.fandom_key AS key"));

it("computes one tag result across a burst of equivalent cold requests", async () => {
  await upsertCard(env.DB, role({ roleId: "tag", tags: ["Space"] }), 1);
  await seedProof(Date.now() + 240_000);
  const { db, queries } = recordD1(env.DB);
  const paths = [
    "/v1/tags?zone=zh&q=Space",
    "/v1/tags?zone=zh&q=%20Space%20&limit=24&offset=0",
    "/v1/tags?zone=zh&q=Space&limit=24.9&offset=0",
  ];
  const replies = await Promise.all(paths.map(path => fetchDiscovery(path, db)));
  for (const reply of replies) {
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ items: [{ tag: "Space", n: 1 }], hasNext: false, limit: 24, offset: 0 });
  }
  expect(tagScans(queries)).toHaveLength(1);

  const warm = await fetchDiscovery(paths[1], db);
  expect(warm.headers.get("X-Cache-Layer")).toBe("edge");
  const distinct = await fetchDiscovery("/v1/tags?zone=zh&q=Garden", db);
  expect(await distinct.json()).toMatchObject({ items: [] });
  expect(tagScans(queries)).toHaveLength(2);
  const metrics = await fetchDiscovery("/metrics", env.DB);
  expect(metrics.status).toBe(200);
  const body = await metrics.text();
  expect(body).toContain('hearthroom_discovery_cache_requests_total{operation="tags",outcome="miss"} 2');
  expect(body).toContain('hearthroom_discovery_cache_requests_total{operation="tags",outcome="coalesced"} 2');
  expect(body).toContain('hearthroom_discovery_cache_requests_total{operation="tags",outcome="hit"} 1');
});

it("shares the fandom aggregation across locales and pages within one proof", async () => {
  await seedFandoms();
  await seedProof(Date.now() + 240_000);
  const { db, queries } = recordD1(env.DB);
  const first = await fetchDiscovery("/v1/fandoms?zone=zh&limit=1&lang=en", db);
  expect(await first.json()).toMatchObject({ items: [{ key: "wd:Q1", fandom: "Orbit", n: 1 }], hasNext: true });
  const japanese = await fetchDiscovery("/v1/fandoms?zone=zh&limit=1", db, { "Accept-Language": "ja" });
  expect(await japanese.json()).toMatchObject({ items: [{ key: "wd:Q1", fandom: "軌道", n: 1 }] });
  const next = await fetchDiscovery("/v1/fandoms?zone=zh&limit=1&offset=1", db);
  expect(await next.json()).toMatchObject({ items: [{ key: "garden", fandom: "Garden", n: 1 }], hasNext: false, offset: 1 });
  expect(fandomScans(queries)).toHaveLength(1);
  const filtered = await fetchDiscovery("/v1/fandoms?zone=zh&q=garden", db);
  expect(await filtered.json()).toMatchObject({ items: [{ key: "garden" }] });
  expect(fandomScans(queries)).toHaveLength(2);
});

it("does not reuse a fandom result after proof expiry or a visibility revision", async () => {
  await seedFandoms();
  const startedAt = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
  await seedProof(startedAt + 20_000);
  const { db, queries } = recordD1(env.DB);
  const url = "/v1/fandoms?zone=zh";
  expect((await fetchDiscovery(url, db)).headers.get("X-Cache-Layer")).toBe("origin");
  clock.mockReturnValue(startedAt + 19_999);
  expect((await fetchDiscovery(url, db)).headers.get("X-Cache-Layer")).toBe("edge");
  clock.mockReturnValue(startedAt + 20_000);
  expect((await fetchDiscovery(url, db)).headers.get("X-Cache-Layer")).toBe("origin");
  await env.DB.prepare("UPDATE cards SET status='unshared' WHERE source_role_id='orbit'").run();
  const response = await fetchDiscovery(url, db);
  expect(await response.json()).toMatchObject({ items: [{ key: "garden" }] });
  expect(fandomScans(queries)).toHaveLength(3);
});
