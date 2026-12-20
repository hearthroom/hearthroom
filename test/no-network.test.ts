import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";

// With the shared afterEach removed this would pass, so Vitest would flag it.
it.fails("fails the calling test even if it ignores a failed outbound request", async () => {
  await fetch("https://outbound.invalid/ignored").then((res) => res.text()).catch(() => {});
});

it("records the blocked method and URL without exposing query strings", async () => {
  const response = await fetch("https://outbound.invalid/probe?token=private");
  expect(response.status).toBe(503);
  expect(await response.text()).toBe("Unmocked outbound request");
  const log = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
  expect(await log.text()).toBe("GET https://outbound.invalid/probe");
});

it("allows explicit mocks", async () => {
  using mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("mocked"));
  expect(await (await fetch("https://outbound.invalid/probe")).text()).toBe("mocked");
  expect(mock).toHaveBeenCalledOnce();
});
