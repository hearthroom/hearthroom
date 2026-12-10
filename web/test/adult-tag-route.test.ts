import { expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  me: null as { accountNumId: number } | null,
  profile: null as { showNsfw: boolean; ageVerified: boolean; adultConsent: boolean } | null,
  restore: vi.fn(async () => {}),
  ensureProfile: vi.fn(async () => {}),
}));
vi.mock("../src/lib/session", () => ({ useSession: () => session }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "", setSurface: () => {} }));

import { router } from "../src/router";

it("replaces a visitor's adult filter while keeping the ordinary search terms", async () => {
  await router.push("/ja/search?q=fixture&tag=wuxia&tag=ntr&offset=24");
  expect(router.currentRoute.value.fullPath).toBe("/ja/search?q=fixture&tag=wuxia");
  expect(session.restore).toHaveBeenCalled();
});

it("restores account preferences before deciding whether to keep an adult filter", async () => {
  session.restore.mockImplementationOnce(async () => {
    session.me = { accountNumId: 1 };
  });
  session.ensureProfile.mockImplementationOnce(async () => {
    session.profile = { showNsfw: true, ageVerified: true, adultConsent: true };
  });
  await router.push("/?tag=ntr");
  expect(router.currentRoute.value.query.tag).toBe("ntr");

  session.profile!.showNsfw = false;
  await router.push("/ja/?tag=ntr");
  expect(router.currentRoute.value.query).toEqual({});
});
