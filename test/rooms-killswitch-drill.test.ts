import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { resetFeatureGateCache } from "../src/feature-gates";
import { parseDrillArgs } from "../scripts/drill-rooms-killswitch.mjs";
import { plan } from "../scripts/test-group.mjs";
import { bearer, identities, makeMember, resetDb, restoreUpstream } from "./helpers";

async function execGate(argv: string[]) {
  const step = plan(argv, {
    provider: "harbor",
    now: Date.now(),
    op: crypto.randomUUID(),
    id: () => crypto.randomUUID(),
  });
  expect(step.error).toBeUndefined();
  const stmts = step.write!.slice(0, -1).map((sql: string) => env.DB.prepare(sql));
  await env.DB.batch(stmts);
  resetFeatureGateCache();
}

async function fetchSite(path: string, init: RequestInit = {}) {
  return worker.fetch(
    new Request(`https://c.test${path}`, init),
    { ...env, ROOMS_ORIGIN: "wss://rooms.test" } as never,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
}

describe("rooms kill-switch drill contract (feature_gates.rooms via test-group.mjs)", () => {
  beforeEach(async () => {
    await resetDb();
    identities({ host: 79001 });
    await makeMember(79001);
  });
  afterEach(restoreUpstream);

  it("blocks prod drill unless --confirm-prod, tokens, and --card are explicitly provided", () => {
    expect(parseDrillArgs(["--mode", "local"]).error).toBeUndefined();
    expect(parseDrillArgs(["--mode", "prod"]).error).toMatch(/--confirm-prod/);
    expect(parseDrillArgs(["--mode", "prod", "--confirm-prod"]).error).toMatch(/--host-token/);
    expect(parseDrillArgs(["--mode", "prod", "--confirm-prod", "--host-token", "a", "--guest-token", "b"]).error).toMatch(/--card/);
    expect(parseDrillArgs(["--mode", "local", "--propagation-timeout-ms", "abc"]).error).toMatch(/--propagation-timeout-ms/);
    expect(parseDrillArgs(["--mode", "local", "--propagation-timeout-ms", "0"]).error).toMatch(/--propagation-timeout-ms/);
    expect(parseDrillArgs(["--mode", "prod", "--confirm-prod", "--host-token", "a", "--guest-token", "b", "--card", "42"]).error).toBeUndefined();
  });

  it("toggling rooms gate via test-group.mjs blocks new rooms (404), preserves single-player (200), and recovers when re-enabled", async () => {
    // 1. 打開總開關：單人 /v1/cards 正常 200；開房端點已放行（不再回 404）
    await execGate(["gate", "rooms", "on"]);
    expect((await fetchSite("/v1/cards?limit=1")).status).toBe(200);
    const openWhileOn = await fetchSite("/v1/rooms", {
      method: "POST",
      headers: { ...bearer("host"), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(openWhileOn.status).toBe(400); // 通過總開關進到 room-entry 參數驗證

    // 2. 一鍵關閉（test-group.mjs gate rooms off）：
    //    所有房間入口一律 404，單人 /v1/cards 維持 200
    await execGate(["gate", "rooms", "off"]);
    expect((await fetchSite("/v1/rooms", { method: "POST", headers: { ...bearer("host"), "Content-Type": "application/json" }, body: JSON.stringify({ card: "1" }) })).status).toBe(404);
    expect((await fetchSite("/v1/rooms/ABCDEFGHJK/enter", { method: "POST", headers: { ...bearer("host"), "Content-Type": "application/json" }, body: "{}" })).status).toBe(404);
    expect((await fetchSite("/v1/rooms/ABCDEFGHJK/invite", { headers: bearer("host") })).status).toBe(404);
    expect((await fetchSite("/v1/rooms/ABCDEFGHJK/next", { method: "POST", headers: { ...bearer("host"), "Content-Type": "application/json" }, body: "{}" })).status).toBe(404);
    expect((await fetchSite("/v1/cards?limit=1")).status).toBe(200);

    // 3. 重新打開：房間入口立刻恢復
    await execGate(["gate", "rooms", "on"]);
    const openRestored = await fetchSite("/v1/rooms", {
      method: "POST",
      headers: { ...bearer("host"), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(openRestored.status).toBe(400);
  });
});
