import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { upstream } from "../src/upstream";
import type { Env } from "../src/types";

afterEach(() => vi.restoreAllMocks());

const calls = (bindings: Partial<Env>, bearer?: string) => {
  const seen: Request[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    seen.push(new Request(input as RequestInfo, init));
    return Response.json({ sharedState: { counters: {} } });
  });
  return upstream.fetchSharedState({ ...env, ARKOLINK_API_BASE: "https://api.arkolink.com", ARKOLINK_OPEN_API_PERCENT: "100", ...bindings } as Env, "synthetic-role", undefined, bearer).then(value => ({ value, headers: seen[0]!.headers, redirect: seen[0]!.redirect }));
};

it("identifies the site backend when it reads a card's shared state anonymously", async () => {
  const { value, headers, redirect } = await calls({ ARKOLINK_EDGE_SECRET: "synthetic-secret" });
  expect(value).toEqual({ counters: {} });
  expect(headers.get("X-Arkolink-Edge-Secret")).toBe("synthetic-secret");
  // 不帶玩家位址：帶了就會被當成替玩家轉送。不跟隨轉址：密鑰不能跟著去別的主機。
  expect(redirect).toBe("manual");
  expect(headers.has("X-Arkolink-Client-IP")).toBe(false);
  expect(headers.has("Authorization")).toBe(false);
});

it("keeps a member's own token next to the site's key, and sends no empty key", async () => {
  const member = await calls({ ARKOLINK_EDGE_SECRET: "synthetic-secret" }, "synthetic-token");
  expect(member.headers.get("X-Arkolink-Edge-Secret")).toBe("synthetic-secret");
  expect(member.headers.get("Authorization")).toBe("Bearer synthetic-token");
  vi.restoreAllMocks();
  const selfHosted = await calls({ ARKOLINK_EDGE_SECRET: undefined });
  expect(selfHosted.headers.has("X-Arkolink-Edge-Secret")).toBe(false);
});
