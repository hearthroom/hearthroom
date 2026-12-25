import { createExecutionContext, SELF, env } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, identities, resetDb, restoreUpstream } from "./helpers";
import worker from "../src/index";
import { upstream } from "../src/upstream";

describe("timeout isolation: restoreUpstream() teardown", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(restoreUpstream);

  // Scenario 1: an in-flight SELF.fetch is mid-flight when the test times out,
  // and finishes its work AFTER afterEach(restoreUpstream) runs.
  it.fails("times out while an in-flight SELF.fetch is still awaiting upstream", async () => {
    let first = true;
    upstream.fetchMe = async () => {
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, 80));
      }
      return { accountNumId: 10001 };
    };
    // First call takes 80ms (> 30ms timeout). When it finishes, the loop tries a second
    // SELF.fetch which will hit the restored real upstream if not stopped/waited!
    for (let i = 0; i < 4; i++) {
      await SELF.fetch("http://example.com/v1/me", { headers: bearer("tok-1") });
    }
  }, 30);

  it("does not cascade unmocked outbound requests or D1 writes into the next test", async () => {
    // Give any leaked background continuation time to fire if isolation failed.
    await new Promise((r) => setTimeout(r, 140));
    const count = await env.DB.prepare("SELECT COUNT(*) AS c FROM members").first<{ c: number }>();
    expect(count?.c).toBe(0);
    // Also verify TEST_OUTBOUND has nothing queued (and afterEach will assert again).
    const log = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
    expect(await log.text()).toBe("");
    // Verify deferred restoreUpstream() actually ran after the timed-out test settled.
    await expect(upstream.fetchMe(env, "tok-1")).rejects.toThrow(/upstream identity failed with 503/);
    const probe = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
    expect(await probe.text()).toBe("GET https://api.previous-provider.test/open/v1/me");
  });
});

describe("timeout isolation: delayed continuation after timeout", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(restoreUpstream);

  it.fails("times out while waiting on a timer before calling SELF.fetch", async () => {
    identities({ "tok-2": 10002 });
    await new Promise((r) => setTimeout(r, 80));
    await SELF.fetch("http://example.com/v1/me", { headers: bearer("tok-2") });
  }, 30);

  it("does not receive delayed SELF.fetch or D1 writes from the timed-out test", async () => {
    await new Promise((r) => setTimeout(r, 120));
    const count = await env.DB.prepare("SELECT COUNT(*) AS c FROM members").first<{ c: number }>();
    expect(count?.c).toBe(0);
    const log = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
    expect(await log.text()).toBe("");
  });
});

describe("timeout isolation: vi.restoreAllMocks() teardown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.fails("times out while an in-flight fetch mock is active", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 70));
      return new Response("mocked");
    });
    await fetch("https://outbound.invalid/first");
    // Second fetch runs after timeout + vi.restoreAllMocks() if not stopped.
    await fetch("https://outbound.invalid/second");
  }, 30);

  it("does not receive unmocked outbound requests after vi.restoreAllMocks()", async () => {
    await new Promise((r) => setTimeout(r, 120));
    const log = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
    expect(await log.text()).toBe("");
  });
});

describe("timeout isolation: in-flight multi-step worker request before restoreUpstream()", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(restoreUpstream);

  // Scenario 4: a single in-flight SELF.fetch awaits fetchMe (slow), then inside the
  // same request calls fetchRole AFTER the test timed out and afterEach(restoreUpstream) ran.
  it.fails("keeps mocks intact until an in-flight worker request settles", async () => {
    upstream.fetchMe = async () => {
      await new Promise((r) => setTimeout(r, 70));
      return { accountNumId: 10004 };
    };
    upstream.fetchRole = async () => {
      throw new Error("fixture role error");
    };
    await SELF.fetch("http://example.com/v1/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer("tok-4") },
      body: JSON.stringify({ operationId: crypto.randomUUID(), roleId: "role-4" }),
    });
  }, 30);

  it("does not leak fetchRole to real upstream from the timed-out request", async () => {
    await new Promise((r) => setTimeout(r, 120));
    const log = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
    expect(await log.text()).toBe("");
  });
});

describe("timeout isolation: direct worker.fetch with waitUntil", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(restoreUpstream);

  it.fails("waits for worker.fetch waitUntil work before restoring upstream", async () => {
    let resolved = false;
    identities({ "tok-5": 10005 });
    const ctx = createExecutionContext();
    ctx.waitUntil((async () => {
      await new Promise((r) => setTimeout(r, 70));
      await upstream.fetchMe(env, "tok-5");
      resolved = true;
    })());
    await worker.fetch(new Request("http://example.com/v1/me", { headers: bearer("tok-5") }), env, ctx);
    await new Promise((r) => setTimeout(r, 120));
    expect(resolved).toBe(true);
  }, 30);

  it("sees clean upstream and no leaked outbound requests after waitUntil timeout", async () => {
    await new Promise((r) => setTimeout(r, 120));
    const log = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
    expect(await log.text()).toBe("");
  });
});

describe("timeout isolation: mid-test restoreUpstream() and unhandled rejections", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(restoreUpstream);

  it("applies mid-test restoreUpstream() immediately after env.DB and SELF.fetch settle", async () => {
    const before = upstream.fetchMe;
    identities({ a: 10006 });
    expect(upstream.fetchMe).not.toBe(before);
    await env.DB.prepare("SELECT 1").first();
    restoreUpstream();
    expect(upstream.fetchMe).toBe(before);

    identities({ a: 10006 });
    expect(upstream.fetchMe).not.toBe(before);
    await SELF.fetch("https://c.test/v1/me", { headers: bearer("a") });
    restoreUpstream();
    expect(upstream.fetchMe).toBe(before);
  });

  it("does not swallow unhandled rejections from unawaited D1 or fetch calls", async () => {
    const reasons: unknown[] = [];
    // Capture the exact `process` unhandledRejection event Vitest listens to, while
    // temporarily detaching Vitest's listener during this probe so the test itself stays green.
    const existing = process.listeners("unhandledRejection") as ((...args: unknown[]) => void)[];
    const onProcessUnhandled = (reason: unknown) => { reasons.push(reason); };
    const onGlobalUnhandled = (event: PromiseRejectionEvent) => { event.preventDefault(); };
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", onProcessUnhandled);
    globalThis.addEventListener("unhandledrejection", onGlobalUnhandled);
    try {
      void env.DB.prepare("SELECT * FROM no_such_timeout_isolation_table").run();
      void env.DB.batch([env.DB.prepare("INSERT INTO no_such_timeout_isolation_table VALUES (1)")]);
      void fetch("bad-url://unhandled-probe");
      await vi.waitFor(() => {
        expect(reasons).toHaveLength(3);
      });
    } finally {
      globalThis.removeEventListener("unhandledrejection", onGlobalUnhandled);
      process.off("unhandledRejection", onProcessUnhandled);
      for (const listener of existing) process.on("unhandledRejection", listener);
    }
  });
});

describe("timeout isolation: timed-out test's own afterEach D1 cleanup still runs", () => {
  let cleanupResult = "not-run";
  beforeAll(async () => {
    await env.DB.exec("CREATE TABLE IF NOT EXISTS timeout_isolation_cleanup_probe(id INTEGER)");
  });
  afterAll(async () => {
    await env.DB.exec("DROP TABLE IF EXISTS timeout_isolation_cleanup_probe");
  });
  afterEach(async () => {
    await env.DB.prepare("DELETE FROM timeout_isolation_cleanup_probe").run();
    cleanupResult = "ok";
  });

  it.fails("writes a row and times out while afterEach cleans the table", async () => {
    await env.DB.prepare("INSERT INTO timeout_isolation_cleanup_probe VALUES (1)").run();
    await new Promise((r) => setTimeout(r, 120));
  }, 40);

  it("sees the table cleaned by the timed-out test's afterEach", async () => {
    expect(cleanupResult).toBe("ok");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM timeout_isolation_cleanup_probe").first<number>("n");
    expect(count).toBe(0);
  });
});

describe("timeout isolation: bounded quiesce when background work does not settle in time", () => {
  let stalledSettled = false;
  let stalledTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveStalled: (() => void) | undefined;
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(restoreUpstream);

  it.fails("finishes teardown within the quiesce bound when an in-flight request stalls past QUIESCE_TIMEOUT_MS", async () => {
    stalledSettled = false;
    // Stalls far past QUIESCE_TIMEOUT_MS (4s) so the next test can assert teardown
    // returned before settlement without depending on fixed millisecond ceilings.
    upstream.fetchMe = () => new Promise((resolve) => {
      resolveStalled = () => resolve({ accountNumId: 10099 });
      stalledTimer = setTimeout(() => {
        stalledSettled = true;
        resolve({ accountNumId: 10099 });
      }, 15_000);
    });
    const ctx = createExecutionContext();
    await worker.fetch(new Request("http://example.com/v1/me", { headers: bearer("tok-stuck") }), env, ctx);
  }, 40);

  it("reaches the next test before the stalled request settles and already restored upstream", async () => {
    try {
      // Teardown must have exited at QUIESCE_TIMEOUT_MS rather than waiting 15s for settlement.
      expect(stalledSettled).toBe(false);
      // Deferred restoreUpstream() must have flushed even though the stalled promise has not resolved yet.
      await expect(upstream.fetchMe(env, "tok-stuck")).rejects.toThrow(/upstream identity failed with 503/);
      const probe = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
      expect(await probe.text()).toBe("GET https://api.previous-provider.test/open/v1/me");
    } finally {
      if (stalledTimer !== undefined) clearTimeout(stalledTimer);
      resolveStalled?.();
    }
  });
});
