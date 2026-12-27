/** device.<site> has no home page: whoever lands on "/" (signed in and opened /login by hand, or left a missing card) goes to the main site. */
import { expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ ready: true, me: { accountNumId: 7 }, restore: async () => undefined }));
vi.mock("../src/lib/session", () => ({ useSession: () => session }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "", setSurface: () => {} }));

it("goes to the main site's home in the same language", async () => {
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://device.sukisuki.ai/login");
  const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
  const { router } = await import("../src/router");
  await router.push("/login?lang=ja");
  await router.push("/?lang=ja");
  expect(replace.mock.calls).toEqual([["https://sukisuki.ai/ja/"]]);
  expect(router.currentRoute.value.path).toBe("/login");
}, 20_000);
