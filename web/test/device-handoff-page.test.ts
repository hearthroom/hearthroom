/** The two steps that carry the sign-in to the device host. Neither may leave the player on a dead end. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "@/lib/i18n";
import { packPath } from "@/lib/pack-path";

const session = vi.hoisted(() => ({ restore: vi.fn(async () => {}), retryRestore: vi.fn(async () => {}), me: null }));
const authRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ useSession: () => session }));
vi.mock("@/lib/managed-auth", async (original) => ({ ...await original<object>(), authRequest }));
vi.mock("@/lib/track", () => ({ track: () => {}, currentSurface: () => "", setSurface: () => {} }));

const replace = vi.fn();
const TO = "/100021/?lang=en&archive=conv-9";
async function mount(host: string, step: "issue" | "complete", hash: string) {
  vi.resetModules();
  vi.stubGlobal("location", { hostname: host, host, origin: `https://${host}`, protocol: "https:", pathname: `/auth/route/${step}`, search: "", hash, href: `https://${host}/auth/route/${step}${hash}`, replace });
  const { default: Page } = await import("@/pages/DeviceHandoffPage.vue");
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: "/auth/route/:step", component: Page, meta: { bare: true, handoff: step } },
    { path: "/:pathMatch(.*)*", component: { render: () => null } },
  ] });
  await router.push(`/auth/route/${step}${hash}`);
  const el = document.createElement("div");
  const app = createApp({ template: "<RouterView />" }).use(createPinia()).use(router).use(i18n);
  app.mount(el);
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  return { el, router, unmount: () => app.unmount() };
}
beforeEach(() => {
  setActivePinia(createPinia()); sessionStorage.clear(); localStorage.clear(); replace.mockReset(); authRequest.mockReset(); session.restore.mockClear(); session.retryRestore.mockClear();
  sessionStorage.setItem("hearthroom.device.going", JSON.stringify({ to: TO, back: "/en/play/100021", at: Date.now() }));
});
afterEach(() => { vi.unstubAllGlobals(); });

it("issues the code and says which card it is for", async () => {
  authRequest.mockResolvedValue({ url: "https://device.sukisuki.ai/auth/route/complete#code=xyz" });
  const page = await mount("sukisuki.ai", "issue", "#request=req");
  expect(authRequest.mock.calls[0]!.slice(0, 2)).toEqual(["route-issue", { request: "req" }]);
  expect(replace).toHaveBeenCalledWith(`https://device.sukisuki.ai/auth/route/complete#code=xyz&to=${packPath(TO)}`);
  expect(sessionStorage.getItem("hearthroom.device.going")).toBeNull();
  page.unmount();
});

it.each([
  ["refused", () => authRequest.mockRejectedValue(new Error("denied"))],
  ["for another host", () => authRequest.mockResolvedValue({ url: "https://evil.test/auth/route/complete#code=x" })],
])("returns to the card on the main site when the code is %s", async (_name, arrange) => {
  arrange();
  const page = await mount("sukisuki.ai", "issue", "#request=req");
  expect(replace).not.toHaveBeenCalled();
  expect(page.router.currentRoute.value.fullPath).toBe("/en/play/100021");
  expect(sessionStorage.getItem("hearthroom.device.stay")).toBe("1");
  page.unmount();
});

it("redeems the code after the first session read, then opens the card", async () => {
  authRequest.mockResolvedValue({ returnTo: TO });
  const page = await mount("device.sukisuki.ai", "complete", `#code=abc&to=${packPath(TO)}`);
  expect(authRequest.mock.calls[0]!.slice(0, 2)).toEqual(["route-redeem", { code: "abc" }]);
  expect(session.restore.mock.invocationCallOrder[0]!).toBeLessThan(authRequest.mock.invocationCallOrder[0]!);
  expect(session.retryRestore).toHaveBeenCalledOnce();
  expect(page.router.currentRoute.value.fullPath).toBe(TO);
  page.unmount();
});

it("goes back to the main site, to the same card and save, when the code cannot be redeemed", async () => {
  authRequest.mockRejectedValue(new Error("used"));
  const page = await mount("device.sukisuki.ai", "complete", `#code=abc&to=${packPath(TO)}`);
  expect(replace).toHaveBeenCalledWith("https://sukisuki.ai/en/play/100021?archive=conv-9#stay");
  page.unmount();
});
