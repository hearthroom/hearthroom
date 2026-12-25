import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { resetFeatureGateCache } from "../src/feature-gates";
import { parseDrillArgs, runDrill } from "../scripts/drill-rooms-killswitch.mjs";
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

  it("prod drill restores gate at most once: skips finally restore when stage 4 already restored or stage 1 failed before off", async () => {
    const prodOpts = {
      mode: "prod" as const,
      site: "https://sukisuki.test",
      card: "42",
      hostToken: "t1",
      guestToken: "t2",
      confirmProd: true,
      propagationTimeoutMs: 1_000,
      json: true,
    };

    const makeWsPair = () => {
      const make = () => ({
        async sendText() { return { ok: true }; },
        async waitMessage() { return { t: "msg" }; },
        close() {},
      });
      return async () => make();
    };

    // 情境 A：全程成功（階段 4 已還原 group:beta），finally 絕不可再多還原一次（防止覆蓋中途人工關閘）
    const callsA: string[] = [];
    let gateA = "group:beta";
    const receiptA = await runDrill(prodOpts, {
      readGate: () => ({ mode: "group", group: "beta" }),
      setGate: (mode, group) => {
        gateA = group ? `${mode}:${group}` : mode;
        callsA.push(gateA);
      },
      api: async (_site, pathname) => {
        if (pathname.startsWith("/v1/cards")) return { status: 200, data: { cards: [] } };
        if (gateA === "off") return { status: 404, data: { error: "not_found" } };
        if (pathname === "/v1/rooms") return { status: 200, data: { code: "ABCDEFGHJK", ticket: "tk", url: "wss://r.test/r/ABCDEFGHJK" } };
        return { status: 200, data: { ticket: "tk2", url: "wss://r.test/r/ABCDEFGHJK" } };
      },
      connectWs: makeWsPair(),
      sleep: async () => {},
    });
    expect(receiptA.ok).toBe(true);
    expect(callsA).toEqual(["off", "group:beta"]);

    // 情境 B：階段 3 失敗（開關仍處於 off），finally 必須補還原一次
    const callsB: string[] = [];
    let gateB = "group:beta";
    let cardsReads = 0;
    await expect(
      runDrill(prodOpts, {
        readGate: () => ({ mode: "group", group: "beta" }),
        setGate: (mode, group) => {
          gateB = group ? `${mode}:${group}` : mode;
          callsB.push(gateB);
        },
        api: async (_site, pathname) => {
          if (pathname.startsWith("/v1/cards")) {
            cardsReads += 1;
            return { status: cardsReads === 1 ? 200 : 503, data: null };
          }
          if (gateB === "off") return { status: 404, data: { error: "not_found" } };
          if (pathname === "/v1/rooms") return { status: 200, data: { code: "ABCDEFGHJK", ticket: "tk", url: "wss://r.test/r/ABCDEFGHJK" } };
          return { status: 200, data: { ticket: "tk2", url: "wss://r.test/r/ABCDEFGHJK" } };
        },
        connectWs: makeWsPair(),
        sleep: async () => {},
      }),
    ).rejects.toThrow(/關閉期間單人端點受影響/);
    expect(callsB).toEqual(["off", "group:beta"]);

    // 情境 C：階段 1 尚未切關前就失敗，finally 絕不動到開關
    const callsC: string[] = [];
    await expect(
      runDrill(prodOpts, {
        readGate: () => ({ mode: "group", group: "beta" }),
        setGate: (mode, group) => callsC.push(group ? `${mode}:${group}` : mode),
        api: async () => ({ status: 500, data: null }),
        connectWs: makeWsPair(),
        sleep: async () => {},
      }),
    ).rejects.toThrow(/關閉前單人端點異常/);
    expect(callsC).toEqual([]);
  });
});
